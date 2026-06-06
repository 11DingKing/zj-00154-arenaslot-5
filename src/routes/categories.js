const express = require("express");
const prisma = require("../utils/prisma");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const categories = await prisma.eventCategory.findMany({
      include: { _count: { select: { teams: true, sessions: true } } },
    });
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const { name, type, defaultDuration, restInterval } = req.body;
    if (!name || !type)
      return res.status(400).json({ error: "名称和类型必填" });

    const category = await prisma.eventCategory.create({
      data: {
        name,
        type,
        defaultDuration: defaultDuration || 10,
        restInterval: restInterval || 20,
      },
    });
    res.json(category);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const category = await prisma.eventCategory.update({
      where: { id: parseInt(req.params.id) },
      data: req.body,
    });
    res.json(category);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    await prisma.eventCategory.delete({
      where: { id: parseInt(req.params.id) },
    });
    res.json({ message: "删除成功" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
