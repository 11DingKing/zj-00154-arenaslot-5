const prisma = require("../utils/prisma");
const dayjs = require("dayjs");
const {
  getSlotDurationMinutes,
  minutesBetween,
  formatDate,
} = require("../utils/time");

const EVENT_TYPE_LABEL = {
  AWARD: "颁奖仪式",
  COMPETITION: "比赛",
  WARMUP: "热身彩排",
};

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

async function getEventTypeVenueDistribution() {
  const venues = await prisma.venue.findMany({
    include: { timeSlots: true, schedules: { include: { session: true } } },
  });

  const result = [];

  for (const venue of venues) {
    const byDate = {};

    for (const slot of venue.timeSlots) {
      const dateKey = formatDate(slot.date);
      if (!byDate[dateKey]) {
        byDate[dateKey] = {
          totalMinutes: 0,
          byEventType: {
            COMPETITION: { minutes: 0, count: 0 },
            AWARD: { minutes: 0, count: 0 },
            WARMUP: { minutes: 0, count: 0 },
          },
        };
      }
      byDate[dateKey].totalMinutes +=
        getSlotDurationMinutes(slot) * venue.maxConcurrentGroups;

      const slotSchedules = venue.schedules.filter(
        (s) => s.timeSlotId === slot.id,
      );
      for (const sch of slotSchedules) {
        const et = sch.eventType || sch.session?.eventType || "COMPETITION";
        const minutes = minutesBetween(sch.startTime, sch.endTime);
        if (!byDate[dateKey].byEventType[et]) {
          byDate[dateKey].byEventType[et] = { minutes: 0, count: 0 };
        }
        byDate[dateKey].byEventType[et].minutes += minutes;
        byDate[dateKey].byEventType[et].count++;
      }
    }

    for (const dateKey of Object.keys(byDate)) {
      const d = byDate[dateKey];
      const breakdown = {};
      for (const et of Object.keys(d.byEventType)) {
        const entry = d.byEventType[et];
        breakdown[et] = {
          label: EVENT_TYPE_LABEL[et] || et,
          minutes: entry.minutes,
          count: entry.count,
          ratio: d.totalMinutes > 0 ? entry.minutes / d.totalMinutes : 0,
          percentage:
            d.totalMinutes > 0
              ? ((entry.minutes / d.totalMinutes) * 100).toFixed(1) + "%"
              : "0%",
        };
      }
      result.push({
        venueId: venue.id,
        venueName: venue.name,
        date: dateKey,
        totalMinutes: d.totalMinutes,
        breakdown,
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
    eventType: cat.eventType,
    priority: cat.priority,
    totalSessions: cat.sessions.length,
    pendingCount: cat.sessions.filter((s) => s.status === "PENDING").length,
    scheduledCount: cat.sessions.filter((s) => s.status === "SCHEDULED").length,
    cancelledCount: cat.sessions.filter((s) => s.status === "CANCELLED").length,
    completedCount: cat.sessions.filter((s) => s.status === "COMPLETED").length,
  }));
}

async function getConflictInterceptionStats() {
  const logs = await prisma.conflictLog.findMany({
    orderBy: { createdAt: "desc" },
  });

  const byType = {};
  const byCause = {};
  for (const log of logs) {
    if (!byType[log.type]) byType[log.type] = 0;
    byType[log.type]++;
    if (!byCause[log.cause]) byCause[log.cause] = 0;
    byCause[log.cause]++;
  }

  return {
    totalInterceptions: logs.length,
    byType,
    byCause,
    normalCount: byCause["NORMAL"] || 0,
    preemptionCount: byCause["PREEMPTION"] || 0,
    recentLogs: logs.slice(-20).reverse(),
  };
}

async function getPreemptionStats() {
  const logs = await prisma.preemptionLog.findMany({
    orderBy: { createdAt: "desc" },
  });

  const byVenue = {};
  const byPreemptorType = {};
  const byPreemptedType = {};
  let rescheduledCount = 0;
  let failedCount = 0;

  for (const log of logs) {
    if (!byVenue[log.venueId]) byVenue[log.venueId] = 0;
    byVenue[log.venueId]++;

    if (!byPreemptorType[log.preemptorEventType]) {
      byPreemptorType[log.preemptorEventType] = 0;
    }
    byPreemptorType[log.preemptorEventType]++;

    if (!byPreemptedType[log.preemptedEventType]) {
      byPreemptedType[log.preemptedEventType] = 0;
    }
    byPreemptedType[log.preemptedEventType]++;

    if (log.rescheduled) {
      rescheduledCount++;
    } else {
      failedCount++;
    }
  }

  const venues = await prisma.venue.findMany({
    select: { id: true, name: true },
  });
  const venueMap = {};
  for (const v of venues) venueMap[v.id] = v.name;

  const byVenueLabeled = {};
  for (const vid of Object.keys(byVenue)) {
    byVenueLabeled[venueMap[vid] || vid] = byVenue[vid];
  }

  const preemptorLabeled = {};
  for (const et of Object.keys(byPreemptorType)) {
    preemptorLabeled[EVENT_TYPE_LABEL[et] || et] = byPreemptorType[et];
  }

  const preemptedLabeled = {};
  for (const et of Object.keys(byPreemptedType)) {
    preemptedLabeled[EVENT_TYPE_LABEL[et] || et] = byPreemptedType[et];
  }

  return {
    totalPreemptions: logs.length,
    rescheduledCount,
    failedCount,
    successRate:
      logs.length > 0
        ? ((rescheduledCount / logs.length) * 100).toFixed(1) + "%"
        : "0%",
    byVenue: byVenueLabeled,
    byPreemptorType: preemptorLabeled,
    byPreemptedType: preemptedLabeled,
    recentPreemptions: logs.slice(-20).reverse(),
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
  const byCause = {};

  for (const a of alerts) {
    byType[a.type] = (byType[a.type] || 0) + 1;
    byLevel[a.level] = (byLevel[a.level] || 0) + 1;
    byCause[a.cause] = (byCause[a.cause] || 0) + 1;
  }

  return {
    total: alerts.length,
    byType,
    byLevel,
    byCause,
    normalAlerts: byCause["NORMAL"] || 0,
    preemptionAlerts: byCause["PREEMPTION"] || 0,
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

  const competitionSchedules = await prisma.schedule.count({
    where: { eventType: "COMPETITION" },
  });
  const awardSchedules = await prisma.schedule.count({
    where: { eventType: "AWARD" },
  });
  const warmupSchedules = await prisma.schedule.count({
    where: { eventType: "WARMUP" },
  });

  const preemptionCount = await prisma.preemptionLog.count();

  return {
    venues,
    sessions,
    schedules,
    categories,
    players,
    teams,
    pendingSessions,
    scheduledSessions,
    eventTypeBreakdown: {
      COMPETITION: { count: competitionSchedules, label: "比赛" },
      AWARD: { count: awardSchedules, label: "颁奖仪式" },
      WARMUP: { count: warmupSchedules, label: "热身彩排" },
    },
    preemptionCount,
  };
}

module.exports = {
  getVenueUtilization,
  getEventTypeVenueDistribution,
  getCategoryDistribution,
  getConflictInterceptionStats,
  getPreemptionStats,
  getTightestPlayerIntervals,
  getAlerts,
  getDashboardStats,
};
