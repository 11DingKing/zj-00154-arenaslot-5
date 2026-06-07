const express = require("express");
const prisma = require("../utils/prisma");
const {
  scheduleSession,
  autoScheduleSession,
  checkVenueConflict,
  checkPlayerRest,
  checkTimeSlotFit,
  rescheduleAfter,
  checkVenueOverloadAlert,
} = require("../services/schedulingService");
const dayjs = require("dayjs");
const { formatDate } = require("../utils/time");

const router = express.Router();

const sessionInclude = {
  category: true,
  team: {
    include: {
      members: {
        include: {
          player: true,
        },
      },
    },
  },
};

router.get("/", async (req, res) => {
  try {
    const { venueId, date } = req.query;
    const where = {};
    if (venueId) where.venueId = parseInt(venueId);
    if (date) {
      const start = dayjs(date).startOf("day").toDate();
      const end = dayjs(date).endOf("day").toDate();
      where.startTime = { gte: start, lte: end };
    }

    const schedules = await prisma.schedule.findMany({
      where: where,
      include: {
        session: { include: sessionInclude },
        venue: true,
        timeSlot: true,
      },
      orderBy: [{ venueId: "asc" }, { startTime: "asc" }],
    });
    res.json(schedules);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const { sessionId, venueId, timeSlotId, startTime } = req.body;
    if (!sessionId || !venueId || !timeSlotId || !startTime) {
      return res
        .status(400)
        .json({ error: "sessionId、venueId、timeSlotId、startTime 均必填" });
    }

    const result = await scheduleSession(
      parseInt(sessionId),
      parseInt(venueId),
      parseInt(timeSlotId),
      startTime,
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/auto/:sessionId", async (req, res) => {
  try {
    const result = await autoScheduleSession(parseInt(req.params.sessionId));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/auto-all", async (req, res) => {
  try {
    const pending = await prisma.session.findMany({
      where: { status: "PENDING" },
      include: { category: true },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    });

    const results = { success: [], failed: [] };

    for (const session of pending) {
      try {
        const r = await autoScheduleSession(session.id);
        results.success.push({
          sessionId: session.id,
          sessionName: session.name,
          eventType: session.eventType,
          priority: session.priority,
          schedule: r.schedule,
          preemption: r.preemption,
        });
      } catch (err) {
        results.failed.push({
          sessionId: session.id,
          sessionName: session.name,
          eventType: session.eventType,
          priority: session.priority,
          error: err.message,
        });
      }
    }

    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/validate", async (req, res) => {
  try {
    const { sessionId, venueId, timeSlotId, startTime, duration } = req.body;

    if (!venueId || !timeSlotId || !startTime || !duration) {
      return res
        .status(400)
        .json({ error: "venueId、timeSlotId、startTime、duration 必填" });
    }

    let session = null;
    if (sessionId) {
      session = await prisma.session.findUnique({
        where: { id: parseInt(sessionId) },
        include: { team: true, category: true },
      });
    }

    const startDT = dayjs(startTime);
    const endDT = startDT.add(parseInt(duration), "minute");

    const timeSlot = await prisma.venueTimeSlot.findUnique({
      where: { id: parseInt(timeSlotId) },
    });
    const slotFit = await checkTimeSlotFit(
      timeSlot,
      startDT.toDate(),
      endDT.toDate(),
    );

    const venueConflict = await checkVenueConflict(
      parseInt(venueId),
      startDT.toDate(),
      endDT.toDate(),
    );

    let restCheck = { valid: true };
    if (session) {
      restCheck = await checkPlayerRest(
        session,
        startDT.toDate(),
        endDT.toDate(),
      );
    }

    res.json({
      canSchedule: slotFit.valid && venueConflict.valid && restCheck.valid,
      checks: {
        timeSlotFit: slotFit,
        venueConflict: venueConflict,
        playerRest: restCheck,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const schedule = await prisma.schedule.findUnique({
      where: { id: parseInt(req.params.id) },
    });
    if (!schedule) return res.status(404).json({ error: "排程不存在" });

    const venueId = schedule.venueId;
    const dateStr = formatDate(schedule.startTime);
    const affectedSchedules = [schedule];

    let rescheduleResult = null;
    await prisma.$transaction(async (tx) => {
      await tx.schedule.delete({ where: { id: parseInt(req.params.id) } });

      const remaining = await tx.schedule.count({
        where: { sessionId: schedule.sessionId },
      });
      if (remaining === 0) {
        await tx.session.update({
          where: { id: schedule.sessionId },
          data: { status: "PENDING" },
        });
      }

      rescheduleResult = await rescheduleAfter(affectedSchedules, tx);
    });

    try {
      await checkVenueOverloadAlert(venueId, dateStr);
      for (const vd of rescheduleResult?.affectedVenueDates || []) {
        await checkVenueOverloadAlert(vd.venueId, vd.dateStr);
      }
    } catch (e) {}

    res.json({
      message: "排程已删除，后续场次已顺延重排",
      rescheduleDetails: {
        conflictCount:
          rescheduleResult?.revalidateResult?.conflicts?.length || 0,
        conflicts: rescheduleResult?.revalidateResult?.conflicts || [],
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
