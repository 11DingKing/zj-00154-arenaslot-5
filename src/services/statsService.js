const prisma = require("../utils/prisma");
const dayjs = require("dayjs");
const {
  getSlotDurationMinutes,
  minutesBetween,
  formatDate,
} = require("../utils/time");

async function getVenueUtilization() {
  const venues = await prisma.venue.findMany({
    include: { timeSlots: true, schedules: true },
  });

  const result = [];

  for (const venue of venues) {
    const byDate = {};

    for (const slot of venue.timeSlots) {
      const dateKey = formatDate(slot.date);
      if (!byDate[dateKey]) {
        byDate[dateKey] = { totalMinutes: 0, usedMinutes: 0, scheduleCount: 0 };
      }
      byDate[dateKey].totalMinutes +=
        getSlotDurationMinutes(slot) * venue.maxConcurrentGroups;

      const slotSchedules = venue.schedules.filter(
        (s) => s.timeSlotId === slot.id,
      );
      for (const sch of slotSchedules) {
        byDate[dateKey].usedMinutes += minutesBetween(
          sch.startTime,
          sch.endTime,
        );
        byDate[dateKey].scheduleCount++;
      }
    }

    for (const dateKey of Object.keys(byDate)) {
      const d = byDate[dateKey];
      result.push({
        venueId: venue.id,
        venueName: venue.name,
        date: dateKey,
        totalMinutes: d.totalMinutes,
        usedMinutes: d.usedMinutes,
        scheduleCount: d.scheduleCount,
        utilizationRate:
          d.totalMinutes > 0 ? d.usedMinutes / d.totalMinutes : 0,
      });
    }
  }

  return result;
}

async function getCategoryDistribution() {
  const categories = await prisma.eventCategory.findMany({
    include: { sessions: true },
  });

  return categories.map((cat) => ({
    categoryId: cat.id,
    categoryName: cat.name,
    categoryType: cat.type,
    totalSessions: cat.sessions.length,
    pendingCount: cat.sessions.filter((s) => s.status === "PENDING").length,
    scheduledCount: cat.sessions.filter((s) => s.status === "SCHEDULED").length,
    cancelledCount: cat.sessions.filter((s) => s.status === "CANCELLED").length,
    completedCount: cat.sessions.filter((s) => s.status === "COMPLETED").length,
  }));
}

async function getConflictInterceptionStats() {
  const logs = await prisma.conflictLog.findMany();

  const byType = {};
  for (const log of logs) {
    if (!byType[log.type]) byType[log.type] = 0;
    byType[log.type]++;
  }

  return {
    totalInterceptions: logs.length,
    byType,
    recentLogs: logs.slice(-20).reverse(),
  };
}

async function getTightestPlayerIntervals() {
  const players = await prisma.player.findMany({
    include: {
      teams: {
        include: {
          team: {
            include: {
              sessions: {
                include: { schedules: true },
              },
            },
          },
        },
      },
    },
  });

  const result = [];

  for (const player of players) {
    const allSchedules = [];

    for (const tp of player.teams) {
      for (const session of tp.team.sessions) {
        for (const sch of session.schedules) {
          allSchedules.push({
            scheduleId: sch.id,
            sessionName: session.name,
            startTime: sch.startTime,
            endTime: sch.endTime,
          });
        }
      }
    }

    allSchedules.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));

    let tightestInterval = null;
    let tightestPair = null;

    for (let i = 0; i < allSchedules.length - 1; i++) {
      const curr = allSchedules[i];
      const next = allSchedules[i + 1];
      const gap = minutesBetween(curr.endTime, next.startTime);

      if (tightestInterval === null || gap < tightestInterval) {
        tightestInterval = gap;
        tightestPair = { from: curr, to: next };
      }
    }

    result.push({
      playerId: player.id,
      playerName: player.name,
      sessionCount: allSchedules.length,
      tightestIntervalMinutes: tightestInterval,
      tightestPair,
    });
  }

  result.sort((a, b) => {
    if (a.tightestIntervalMinutes === null) return 1;
    if (b.tightestIntervalMinutes === null) return -1;
    return a.tightestIntervalMinutes - b.tightestIntervalMinutes;
  });

  return result;
}

async function getAlerts() {
  const alerts = await prisma.alertLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  const byType = {};
  const byLevel = {};

  for (const a of alerts) {
    byType[a.type] = (byType[a.type] || 0) + 1;
    byLevel[a.level] = (byLevel[a.level] || 0) + 1;
  }

  return {
    total: alerts.length,
    byType,
    byLevel,
    alerts,
  };
}

async function getDashboardStats() {
  const [venues, sessions, schedules, categories, players, teams] =
    await Promise.all([
      prisma.venue.count(),
      prisma.session.count(),
      prisma.schedule.count(),
      prisma.eventCategory.count(),
      prisma.player.count(),
      prisma.team.count(),
    ]);

  const pendingSessions = await prisma.session.count({
    where: { status: "PENDING" },
  });
  const scheduledSessions = await prisma.session.count({
    where: { status: "SCHEDULED" },
  });

  return {
    venues,
    sessions,
    schedules,
    categories,
    players,
    teams,
    pendingSessions,
    scheduledSessions,
  };
}

module.exports = {
  getVenueUtilization,
  getCategoryDistribution,
  getConflictInterceptionStats,
  getTightestPlayerIntervals,
  getAlerts,
  getDashboardStats,
};
