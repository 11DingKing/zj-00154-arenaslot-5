const express = require("express");
const {
  getVenueUtilization,
  getEventTypeVenueDistribution,
  getCategoryDistribution,
  getConflictInterceptionStats,
  getPreemptionStats,
  getTightestPlayerIntervals,
  getAlerts,
  getDashboardStats,
} = require("../services/statsService");

const router = express.Router();

router.get("/dashboard", async (req, res) => {
  try {
    const stats = await getDashboardStats();
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/venue-utilization", async (req, res) => {
  try {
    const data = await getVenueUtilization();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/event-type-distribution", async (req, res) => {
  try {
    const data = await getEventTypeVenueDistribution();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/category-distribution", async (req, res) => {
  try {
    const data = await getCategoryDistribution();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/conflicts", async (req, res) => {
  try {
    const data = await getConflictInterceptionStats();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/preemptions", async (req, res) => {
  try {
    const data = await getPreemptionStats();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/tightest-intervals", async (req, res) => {
  try {
    const data = await getTightestPlayerIntervals();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/alerts", async (req, res) => {
  try {
    const data = await getAlerts();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
