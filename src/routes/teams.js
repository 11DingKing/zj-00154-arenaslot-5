const express = require("express");
const prisma = require("../utils/prisma");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const teams = await prisma.team.findMany({
      include: {
        category: true,
        members: { include: { player: true } },
        _count: { select: { sessions: true } },
      },
    });
    res.json(teams);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const { name, categoryId, playerIds } = req.body;
    if (!name || !categoryId) {
      return res.status(400).json({ error: "名称和项目类别必填" });
    }

    const team = await prisma.team.create({
      data: {
        name,
        categoryId: parseInt(categoryId),
        members:
          playerIds && playerIds.length > 0
            ? { create: playerIds.map((pid) => ({ playerId: parseInt(pid) })) }
            : undefined,
      },
      include: { members: { include: { player: true } }, category: true },
    });
    res.json(team);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/members", async (req, res) => {
  try {
    const teamId = parseInt(req.params.id);
    const { playerIds } = req.body;

    if (!playerIds || !Array.isArray(playerIds)) {
      return res.status(400).json({ error: "playerIds 必须是数组" });
    }

    const existing = await prisma.teamPlayer.findMany({
      where: { teamId },
      select: { playerId: true },
    });
    const existingIds = new Set(existing.map((e) => e.playerId));

    const toAdd = playerIds.filter((pid) => !existingIds.has(parseInt(pid)));

    if (toAdd.length > 0) {
      await prisma.teamPlayer.createMany({
        data: toAdd.map((pid) => ({ teamId, playerId: parseInt(pid) })),
      });
    }

    const team = await prisma.team.findUnique({
      where: { id: teamId },
      include: { members: { include: { player: true } } },
    });
    res.json(team);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id/members/:playerId", async (req, res) => {
  try {
    const teamId = parseInt(req.params.id);
    const playerId = parseInt(req.params.playerId);
    await prisma.teamPlayer.delete({
      where: { teamId_playerId: { teamId, playerId } },
    });
    res.json({ message: "已从队伍中移除该选手" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const { name, categoryId } = req.body;
    const team = await prisma.team.update({
      where: { id: parseInt(req.params.id) },
      data: {
        name: name || undefined,
        categoryId: categoryId ? parseInt(categoryId) : undefined,
      },
    });
    res.json(team);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    await prisma.team.delete({ where: { id: parseInt(req.params.id) } });
    res.json({ message: "删除成功" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
