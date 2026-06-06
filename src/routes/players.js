const express = require("express");
const prisma = require("../utils/prisma");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const players = await prisma.player.findMany({
      include: {
        teams: {
          include: {
            team: { include: { category: true } },
          },
        },
      },
    });
    res.json(players);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const { name, gender } = req.body;
    if (!name) return res.status(400).json({ error: "选手姓名必填" });
    const player = await prisma.player.create({ data: { name, gender } });
    res.json(player);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const { name, gender } = req.body;
    const player = await prisma.player.update({
      where: { id: parseInt(req.params.id) },
      data: { name, gender },
    });
    res.json(player);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    await prisma.player.delete({ where: { id: parseInt(req.params.id) } });
    res.json({ message: "删除成功" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
