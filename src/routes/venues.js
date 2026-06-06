const express = require("express");
const prisma = require("../utils/prisma");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const venues = await prisma.venue.findMany({
      include: {
        timeSlots: { orderBy: [{ date: "asc" }, { startTime: "asc" }] },
        _count: { select: { schedules: true } },
      },
    });
    res.json(venues);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const { name, maxConcurrentGroups } = req.body;
    if (!name) return res.status(400).json({ error: "场地名称必填" });

    const venue = await prisma.venue.create({
      data: {
        name,
        maxConcurrentGroups: maxConcurrentGroups || 1,
      },
    });
    res.json(venue);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const venue = await prisma.venue.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        timeSlots: { orderBy: [{ date: "asc" }, { startTime: "asc" }] },
        schedules: {
          include: { session: { include: { category: true, team: true } } },
          orderBy: { startTime: "asc" },
        },
      },
    });
    if (!venue) return res.status(404).json({ error: "场地不存在" });
    res.json(venue);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const { name, maxConcurrentGroups } = req.body;
    const venue = await prisma.venue.update({
      where: { id: parseInt(req.params.id) },
      data: {
        name: name || undefined,
        maxConcurrentGroups: maxConcurrentGroups || undefined,
      },
    });
    res.json(venue);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    await prisma.venue.delete({ where: { id: parseInt(req.params.id) } });
    res.json({ message: "删除成功" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/timeslots", async (req, res) => {
  try {
    const venueId = parseInt(req.params.id);
    const { date, startTime, endTime } = req.body;

    if (!date || !startTime || !endTime) {
      return res.status(400).json({ error: "日期、开始时间、结束时间均必填" });
    }

    const timeSlot = await prisma.venueTimeSlot.create({
      data: { venueId, date: new Date(date), startTime, endTime },
    });
    res.json(timeSlot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/timeslots/:slotId", async (req, res) => {
  try {
    const { date, startTime, endTime } = req.body;
    const slot = await prisma.venueTimeSlot.update({
      where: { id: parseInt(req.params.slotId) },
      data: {
        date: date ? new Date(date) : undefined,
        startTime: startTime || undefined,
        endTime: endTime || undefined,
      },
    });
    res.json(slot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/timeslots/:slotId", async (req, res) => {
  try {
    await prisma.venueTimeSlot.delete({
      where: { id: parseInt(req.params.slotId) },
    });
    res.json({ message: "时段删除成功" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
