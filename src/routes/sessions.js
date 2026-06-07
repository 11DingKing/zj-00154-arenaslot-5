const express = require("express");
const prisma = require("../utils/prisma");
const {
  updateSessionDuration,
  cancelSession,
} = require("../services/schedulingService");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const { status, categoryId } = req.query;
    const where = {};
    if (status) where.status = status;
    if (categoryId) where.categoryId = parseInt(categoryId);

    const sessions = await prisma.session.findMany({
      where,
      include: {
        category: true,
        team: { include: { members: { include: { player: true } } } },
        schedules: { include: { venue: true, timeSlot: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json(sessions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const { name, categoryId, teamId, duration, eventType, priority } =
      req.body;

    if (!name || !categoryId) {
      return res.status(400).json({ error: "名称、项目类别必填" });
    }

    const category = await prisma.eventCategory.findUnique({
      where: { id: parseInt(categoryId) },
    });
    if (!category) {
      return res.status(404).json({ error: "项目类别不存在" });
    }

    if (category.eventType === "COMPETITION" && !teamId) {
      return res.status(400).json({ error: "比赛类场次必须指定参赛组合" });
    }

    let actualDuration = duration;
    if (!actualDuration) {
      actualDuration = category?.defaultDuration || 10;
    }

    const session = await prisma.session.create({
      data: {
        name,
        categoryId: parseInt(categoryId),
        teamId: teamId ? parseInt(teamId) : null,
        eventType: eventType || category.eventType || "COMPETITION",
        priority:
          priority !== undefined ? parseInt(priority) : category.priority || 2,
        duration: actualDuration,
        status: "PENDING",
      },
      include: {
        category: true,
        team: { include: { members: { include: { player: true } } } },
      },
    });
    res.json(session);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const session = await prisma.session.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        category: true,
        team: { include: { members: { include: { player: true } } } },
        schedules: { include: { venue: true, timeSlot: true } },
      },
    });
    if (!session) return res.status(404).json({ error: "场次不存在" });
    res.json(session);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/:id/duration", async (req, res) => {
  try {
    const { duration } = req.body;
    if (!duration || duration <= 0) {
      return res.status(400).json({ error: "时长必须为正整数(分钟)" });
    }

    const result = await updateSessionDuration(
      parseInt(req.params.id),
      parseInt(duration),
    );
    res.json({ message: "时长已更新，后续场次已顺延重排", result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/:id/cancel", async (req, res) => {
  try {
    const result = await cancelSession(parseInt(req.params.id));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put("/:id/status", async (req, res) => {
  try {
    const { status } = req.body;
    const allowed = ["PENDING", "SCHEDULED", "COMPLETED", "CANCELLED"];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: "无效的状态值" });
    }
    const session = await prisma.session.update({
      where: { id: parseInt(req.params.id) },
      data: { status },
    });
    res.json(session);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    await prisma.session.delete({ where: { id: parseInt(req.params.id) } });
    res.json({ message: "场次已删除" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
