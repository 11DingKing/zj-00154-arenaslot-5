const prisma = require("../utils/prisma");
const dayjs = require("dayjs");
const {
  parseTime,
  timeToMinutes,
  minutesToTime,
  getSlotDurationMinutes,
  formatDate,
  formatDateTime,
  minutesBetween,
} = require("../utils/time");

const REST_INTERVAL_DEFAULT = 20;
const VENUE_OVERLOAD_THRESHOLD = 0.9;

const EVENT_TYPE_PRIORITY = {
  AWARD: 1,
  COMPETITION: 2,
  WARMUP: 3,
};

const EVENT_TYPE_LABEL = {
  AWARD: "颁奖仪式",
  COMPETITION: "比赛",
  WARMUP: "热身彩排",
};

function getEventTypePriority(eventType) {
  return EVENT_TYPE_PRIORITY[eventType] ?? 2;
}

function isHigherPriority(newEventType, existingEventType) {
  return (
    getEventTypePriority(newEventType) < getEventTypePriority(existingEventType)
  );
}

async function logConflict(
  type,
  message,
  sessionId = null,
  scheduleId = null,
  cause = "NORMAL",
) {
  await prisma.conflictLog.create({
    data: { type, message, sessionId, scheduleId, cause },
  });
}

async function logAlert(
  type,
  level,
  message,
  venueId = null,
  date = null,
  scheduleId = null,
  cause = "NORMAL",
) {
  await prisma.alertLog.create({
    data: { type, level, message, venueId, date, scheduleId, cause },
  });
}

async function logPreemption(data) {
  await prisma.preemptionLog.create({ data });
}

async function getTeamPlayerIds(teamId) {
  if (!teamId) return [];
  const members = await prisma.teamPlayer.findMany({
    where: { teamId },
    select: { playerId: true },
  });
  return members.map((m) => m.playerId);
}

async function getTeamPlayerIdsWithTx(tx, teamId) {
  if (!teamId) return [];
  const members = await tx.teamPlayer.findMany({
    where: { teamId },
    select: { playerId: true },
  });
  return members.map((m) => m.playerId);
}

async function findOverlappingSchedules(
  tx,
  venueId,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  const allSchedules = await tx.schedule.findMany({
    where: {
      venueId,
      id: excludeScheduleId ? { not: excludeScheduleId } : undefined,
    },
    include: { session: true },
  });

  const newStart = dayjs(startTime);
  const newEnd = dayjs(endTime);
  const overlapping = [];

  for (const sch of allSchedules) {
    const schStart = dayjs(sch.startTime);
    const schEnd = dayjs(sch.endTime);
    const hasOverlap = newStart.isBefore(schEnd) && newEnd.isAfter(schStart);
    if (hasOverlap) {
      overlapping.push(sch);
    }
  }
  return overlapping;
}

async function checkVenueConflict(
  venueId,
  startTime,
  endTime,
  excludeScheduleId = null,
  eventType = "COMPETITION",
) {
  const venue = await prisma.venue.findUnique({ where: { id: venueId } });
  if (!venue) return { valid: false, reason: "场地不存在" };

  const maxConcurrent = venue.maxConcurrentGroups;
  const overlapping = await findOverlappingSchedules(
    prisma,
    venueId,
    startTime,
    endTime,
    excludeScheduleId,
  );

  const lowerPriorityOverlapping = overlapping.filter((sch) =>
    isHigherPriority(eventType, sch.eventType),
  );
  const sameOrHigherOverlapping = overlapping.filter(
    (sch) => !isHigherPriority(eventType, sch.eventType),
  );

  if (sameOrHigherOverlapping.length >= maxConcurrent) {
    const names = sameOrHigherOverlapping
      .map((s) => s.session?.name)
      .filter(Boolean);
    return {
      valid: false,
      reason: `场地${venue.name}该时段已同时安排${sameOrHigherOverlapping.length}个同等或更高优先级场次(${names.join(", ")})，时间存在交叉，已达最大并发数${maxConcurrent}`,
      type: "VENUE_CONFLICT",
      preemptable: false,
      overlappingSchedules: sameOrHigherOverlapping,
    };
  }

  if (
    overlapping.length >= maxConcurrent &&
    lowerPriorityOverlapping.length > 0
  ) {
    const names = overlapping
      .map(
        (s) =>
          `${s.session?.name}(${EVENT_TYPE_LABEL[s.eventType] || s.eventType})`,
      )
      .filter(Boolean);
    return {
      valid: false,
      reason: `场地${venue.name}该时段已有${overlapping.length}个场次(${names.join(", ")})，但其中${lowerPriorityOverlapping.length}个为低优先级，可尝试抢占`,
      type: "VENUE_CONFLICT",
      preemptable: true,
      overlappingSchedules: overlapping,
      lowerPrioritySchedules: lowerPriorityOverlapping,
    };
  }

  return { valid: true };
}

async function checkVenueConflictWithTx(
  tx,
  venueId,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  const venue = await tx.venue.findUnique({ where: { id: venueId } });
  if (!venue) return { valid: false, reason: "场地不存在" };

  const maxConcurrent = venue.maxConcurrentGroups;
  const overlapping = await findOverlappingSchedules(
    tx,
    venueId,
    startTime,
    endTime,
    excludeScheduleId,
  );

  if (overlapping.length >= maxConcurrent) {
    const names = overlapping.map((s) => s.session?.name).filter(Boolean);
    return {
      valid: false,
      reason: `场地${venue.name}该时段已同时安排${overlapping.length}个场次(${names.join(", ")})，时间存在交叉，已达最大并发数${maxConcurrent}`,
      type: "VENUE_CONFLICT",
    };
  }

  return { valid: true };
}

async function checkPlayerRest(
  session,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  if (!session || !session.teamId) return { valid: true };

  const playerIds = await getTeamPlayerIds(session.teamId);
  if (playerIds.length === 0) return { valid: true };

  const category = await prisma.eventCategory.findUnique({
    where: { id: session.categoryId },
  });
  const restInterval = category?.restInterval || REST_INTERVAL_DEFAULT;
  if (restInterval === 0) return { valid: true };

  const allSessionsForPlayers = await prisma.session.findMany({
    where: {
      team: {
        members: {
          some: { playerId: { in: playerIds } },
        },
      },
      id: { not: session.id },
    },
    include: { schedules: true },
  });

  const newStart = dayjs(startTime);
  const newEnd = dayjs(endTime);

  for (const s of allSessionsForPlayers) {
    for (const sch of s.schedules) {
      if (excludeScheduleId && sch.id === excludeScheduleId) continue;

      const schStart = dayjs(sch.startTime);
      const schEnd = dayjs(sch.endTime);

      const hasOverlap = newStart.isBefore(schEnd) && newEnd.isAfter(schStart);
      if (hasOverlap) {
        const commonPlayers = await getCommonPlayers(session.teamId, s.teamId);
        return {
          valid: false,
          reason: `选手 ${commonPlayers.map((p) => p.name).join(", ")} 的场次时间存在交叉(本场: ${newStart.format("HH:mm")}-${newEnd.format("HH:mm")}, 已有场次: ${schStart.format("HH:mm")}-${schEnd.format("HH:mm")})`,
          type: "PLAYER_REST",
        };
      }

      const beforeGap = newStart.diff(schEnd, "minute");
      if (
        (newStart.isAfter(schEnd) || newStart.isSame(schEnd)) &&
        beforeGap < restInterval
      ) {
        const commonPlayers = await getCommonPlayers(session.teamId, s.teamId);
        return {
          valid: false,
          reason: `选手 ${commonPlayers.map((p) => p.name).join(", ")} 比赛间隔仅${beforeGap}分钟(上一场 ${schStart.format("HH:mm")}-${schEnd.format("HH:mm")} 结束, 本场 ${newStart.format("HH:mm")} 开始), 不足${restInterval}分钟休息间隔`,
          type: "PLAYER_REST",
        };
      }

      const afterGap = schStart.diff(newEnd, "minute");
      if (
        (newEnd.isBefore(schStart) || newEnd.isSame(schStart)) &&
        afterGap < restInterval
      ) {
        const commonPlayers = await getCommonPlayers(session.teamId, s.teamId);
        return {
          valid: false,
          reason: `选手 ${commonPlayers.map((p) => p.name).join(", ")} 比赛间隔仅${afterGap}分钟(本场 ${newStart.format("HH:mm")}-${newEnd.format("HH:mm")} 结束, 下一场 ${schStart.format("HH:mm")} 开始), 不足${restInterval}分钟休息间隔`,
          type: "PLAYER_REST",
        };
      }
    }
  }

  return { valid: true };
}

async function checkPlayerRestWithTx(
  tx,
  session,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  if (!session || !session.teamId) return { valid: true };

  const playerIds = await getTeamPlayerIdsWithTx(tx, session.teamId);
  if (playerIds.length === 0) return { valid: true };

  const category = await tx.eventCategory.findUnique({
    where: { id: session.categoryId },
  });
  const restInterval = category?.restInterval || REST_INTERVAL_DEFAULT;
  if (restInterval === 0) return { valid: true };

  const allSessions = await tx.session.findMany({
    where: {
      team: {
        members: { some: { playerId: { in: playerIds } } },
      },
      id: { not: session.id },
    },
    include: { schedules: true },
  });

  const newStart = dayjs(startTime);
  const newEnd = dayjs(endTime);

  for (const s of allSessions) {
    for (const sch of s.schedules) {
      if (excludeScheduleId && sch.id === excludeScheduleId) continue;

      const schStart = dayjs(sch.startTime);
      const schEnd = dayjs(sch.endTime);

      const hasOverlap = newStart.isBefore(schEnd) && newEnd.isAfter(schStart);
      if (hasOverlap) {
        return {
          valid: false,
          reason: `与其他场次时间存在交叉(本场: ${newStart.format("HH:mm")}-${newEnd.format("HH:mm")}, 已有场次: ${schStart.format("HH:mm")}-${schEnd.format("HH:mm")})`,
          type: "PLAYER_REST",
        };
      }

      const beforeGap = newStart.diff(schEnd, "minute");
      if (
        (newStart.isAfter(schEnd) || newStart.isSame(schEnd)) &&
        beforeGap < restInterval
      ) {
        return {
          valid: false,
          reason: `休息间隔仅${beforeGap}分钟(上一场 ${schStart.format("HH:mm")}-${schEnd.format("HH:mm")} 结束, 本场 ${newStart.format("HH:mm")} 开始)`,
          type: "PLAYER_REST",
        };
      }

      const afterGap = schStart.diff(newEnd, "minute");
      if (
        (newEnd.isBefore(schStart) || newEnd.isSame(schStart)) &&
        afterGap < restInterval
      ) {
        return {
          valid: false,
          reason: `休息间隔仅${afterGap}分钟(本场 ${newStart.format("HH:mm")}-${newEnd.format("HH:mm")} 结束, 下一场 ${schStart.format("HH:mm")} 开始)`,
          type: "PLAYER_REST",
        };
      }
    }
  }

  return { valid: true };
}

async function getCommonPlayers(teamId1, teamId2) {
  if (!teamId1 || !teamId2) return [];
  const members1 = await prisma.teamPlayer.findMany({
    where: { teamId: teamId1 },
    include: { player: true },
  });
  const members2 = await prisma.teamPlayer.findMany({
    where: { teamId: teamId2 },
    select: { playerId: true },
  });
  const ids2 = new Set(members2.map((m) => m.playerId));
  return members1.filter((m) => ids2.has(m.playerId)).map((m) => m.player);
}

async function checkTimeSlotFit(
  timeSlot,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  const slotDate = formatDate(timeSlot.date);
  const startDate = formatDate(startTime);
  const endDate = formatDate(endTime);

  if (slotDate !== startDate || slotDate !== endDate) {
    return { valid: false, reason: "场次时间与时段日期不匹配" };
  }

  const sessionStartMin = timeToMinutes(
    formatDateTime(startTime).split(" ")[1],
  );
  const sessionEndMin = timeToMinutes(formatDateTime(endTime).split(" ")[1]);
  const slotStartMin = timeToMinutes(timeSlot.startTime);
  const slotEndMin = timeToMinutes(timeSlot.endTime);
  const sessionDuration = sessionEndMin - sessionStartMin;

  if (sessionStartMin < slotStartMin || sessionEndMin > slotEndMin) {
    return {
      valid: false,
      reason: `场次时间超出时段边界(场次: ${minutesToTime(sessionStartMin)}-${minutesToTime(sessionEndMin)}, 时段: ${timeSlot.startTime}-${timeSlot.endTime})`,
      type: "TIME_SLOT_OVERFLOW",
    };
  }

  const venue = await prisma.venue.findUnique({
    where: { id: timeSlot.venueId },
  });
  if (!venue) return { valid: false, reason: "场地不存在" };
  const maxConcurrent = venue.maxConcurrentGroups;

  const existingInSlot = await prisma.schedule.findMany({
    where: {
      venueId: timeSlot.venueId,
      timeSlotId: timeSlot.id,
      id: excludeScheduleId ? { not: excludeScheduleId } : undefined,
    },
    select: { startTime: true, endTime: true, id: true },
  });

  const slotDuration = slotEndMin - slotStartMin;
  const totalCapacity = slotDuration * maxConcurrent;
  let usedMinutes = 0;
  for (const sch of existingInSlot) {
    usedMinutes += minutesBetween(sch.startTime, sch.endTime);
  }
  const remainingCapacity = totalCapacity - usedMinutes;

  if (sessionDuration > remainingCapacity) {
    return {
      valid: false,
      reason: `时段余量不足(剩余${remainingCapacity}分钟, 场次需要${sessionDuration}分钟, 时段总容量${totalCapacity}分钟/${maxConcurrent}条赛道)`,
      type: "TIME_SLOT_OVERFLOW",
    };
  }

  if (existingInSlot.length >= maxConcurrent) {
    const allOverlap = existingInSlot.every((sch) => {
      const sMin = timeToMinutes(formatDateTime(sch.startTime).split(" ")[1]);
      const eMin = timeToMinutes(formatDateTime(sch.endTime).split(" ")[1]);
      return sessionStartMin < eMin && sessionEndMin > sMin;
    });
    if (allOverlap) {
      return {
        valid: false,
        reason: `该时段已同时安排${existingInSlot.length}个场次, 已达最大并发数${maxConcurrent}`,
        type: "VENUE_CONFLICT",
      };
    }
  }

  return { valid: true };
}

async function checkTimeSlotFitWithTx(
  tx,
  timeSlot,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  const slotDate = formatDate(timeSlot.date);
  const startDate = formatDate(startTime);
  const endDate = formatDate(endTime);

  if (slotDate !== startDate || slotDate !== endDate) {
    return { valid: false, reason: "场次时间与时段日期不匹配" };
  }

  const sessionStartMin = timeToMinutes(
    formatDateTime(startTime).split(" ")[1],
  );
  const sessionEndMin = timeToMinutes(formatDateTime(endTime).split(" ")[1]);
  const slotStartMin = timeToMinutes(timeSlot.startTime);
  const slotEndMin = timeToMinutes(timeSlot.endTime);
  const sessionDuration = sessionEndMin - sessionStartMin;

  if (sessionStartMin < slotStartMin || sessionEndMin > slotEndMin) {
    return {
      valid: false,
      reason: `场次时间超出时段边界(场次: ${minutesToTime(sessionStartMin)}-${minutesToTime(sessionEndMin)}, 时段: ${timeSlot.startTime}-${timeSlot.endTime})`,
      type: "TIME_SLOT_OVERFLOW",
    };
  }

  const venue = await tx.venue.findUnique({ where: { id: timeSlot.venueId } });
  if (!venue) return { valid: false, reason: "场地不存在" };
  const maxConcurrent = venue.maxConcurrentGroups;

  const existingInSlot = await tx.schedule.findMany({
    where: {
      venueId: timeSlot.venueId,
      timeSlotId: timeSlot.id,
      id: excludeScheduleId ? { not: excludeScheduleId } : undefined,
    },
    select: { startTime: true, endTime: true, id: true },
  });

  const slotDuration = slotEndMin - slotStartMin;
  const totalCapacity = slotDuration * maxConcurrent;
  let usedMinutes = 0;
  for (const sch of existingInSlot) {
    usedMinutes += minutesBetween(sch.startTime, sch.endTime);
  }
  const remainingCapacity = totalCapacity - usedMinutes;

  if (sessionDuration > remainingCapacity) {
    return {
      valid: false,
      reason: `时段余量不足(剩余${remainingCapacity}分钟, 场次需要${sessionDuration}分钟, 时段总容量${totalCapacity}分钟/${maxConcurrent}条赛道)`,
      type: "TIME_SLOT_OVERFLOW",
    };
  }

  if (existingInSlot.length >= maxConcurrent) {
    const allOverlap = existingInSlot.every((sch) => {
      const sMin = timeToMinutes(formatDateTime(sch.startTime).split(" ")[1]);
      const eMin = timeToMinutes(formatDateTime(sch.endTime).split(" ")[1]);
      return sessionStartMin < eMin && sessionEndMin > sMin;
    });
    if (allOverlap) {
      return {
        valid: false,
        reason: `该时段已同时安排${existingInSlot.length}个场次, 已达最大并发数${maxConcurrent}`,
        type: "VENUE_CONFLICT",
      };
    }
  }

  return { valid: true };
}

async function findNextAvailableSlotForSchedule(
  tx,
  schedule,
  excludeOriginal = true,
) {
  const session = await tx.session.findUnique({
    where: { id: schedule.sessionId },
    include: { category: true, team: true },
  });
  const duration =
    session?.duration || schedule.endTime
      ? dayjs(schedule.endTime).diff(dayjs(schedule.startTime), "minute")
      : 10;

  const allTimeSlots = await tx.venueTimeSlot.findMany({
    include: { venue: true },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });

  for (const slot of allTimeSlots) {
    if (excludeOriginal && slot.id === schedule.timeSlotId) continue;

    const slotStartMin = timeToMinutes(slot.startTime);
    const slotEndMin = timeToMinutes(slot.endTime);
    const slotDate = formatDate(slot.date);

    const existingInSlot = await tx.schedule.findMany({
      where: {
        venueId: slot.venueId,
        timeSlotId: slot.id,
        id: { not: schedule.id },
      },
      orderBy: { startTime: "asc" },
      include: { session: true },
    });

    const venue = await tx.venue.findUnique({ where: { id: slot.venueId } });
    const maxConcurrent = venue.maxConcurrentGroups;

    for (
      let offset = 0;
      offset <= slotEndMin - slotStartMin - duration;
      offset += 5
    ) {
      const tryStartMin = slotStartMin + offset;
      const tryEndMin = tryStartMin + duration;
      if (tryEndMin > slotEndMin) break;

      const startTimeStr = minutesToTime(tryStartMin);
      const startDT = parseTime(slotDate, startTimeStr).toDate();
      const endDT = parseTime(slotDate, minutesToTime(tryEndMin)).toDate();

      const slotFit = await checkTimeSlotFitWithTx(
        tx,
        slot,
        startDT,
        endDT,
        schedule.id,
      );
      if (!slotFit.valid) continue;

      const venueConflict = await checkVenueConflictWithTx(
        tx,
        slot.venueId,
        startDT,
        endDT,
        schedule.id,
      );
      if (!venueConflict.valid) continue;

      if (session) {
        const restCheck = await checkPlayerRestWithTx(
          tx,
          session,
          startDT,
          endDT,
          schedule.id,
        );
        if (!restCheck.valid) continue;
      }

      return {
        venueId: slot.venueId,
        timeSlotId: slot.id,
        startTime: startDT,
        endTime: endDT,
      };
    }
  }

  return null;
}

async function findNextAvailableSlotForScheduleStandalone(
  schedule,
  excludeOriginal = true,
) {
  const session = await prisma.session.findUnique({
    where: { id: schedule.sessionId },
    include: { category: true, team: true },
  });
  const duration = session?.duration
    ? session.duration
    : schedule.endTime
      ? dayjs(schedule.endTime).diff(dayjs(schedule.startTime), "minute")
      : 10;

  const allTimeSlots = await prisma.venueTimeSlot.findMany({
    include: { venue: true },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });

  for (const slot of allTimeSlots) {
    if (excludeOriginal && slot.id === schedule.timeSlotId) continue;

    const slotStartMin = timeToMinutes(slot.startTime);
    const slotEndMin = timeToMinutes(slot.endTime);
    const slotDate = formatDate(slot.date);

    for (
      let offset = 0;
      offset <= slotEndMin - slotStartMin - duration;
      offset += 5
    ) {
      const tryStartMin = slotStartMin + offset;
      const tryEndMin = tryStartMin + duration;
      if (tryEndMin > slotEndMin) break;

      const startTimeStr = minutesToTime(tryStartMin);
      const startDT = parseTime(slotDate, startTimeStr).toDate();
      const endDT = parseTime(slotDate, minutesToTime(tryEndMin)).toDate();

      const slotFit = await checkTimeSlotFit(slot, startDT, endDT, schedule.id);
      if (!slotFit.valid) continue;

      const venueConflict = await checkVenueConflictSimple(
        slot.venueId,
        startDT,
        endDT,
        schedule.id,
      );
      if (!venueConflict.valid) continue;

      if (session) {
        const restCheck = await checkPlayerRest(
          session,
          startDT,
          endDT,
          schedule.id,
        );
        if (!restCheck.valid) continue;
      }

      return {
        venueId: slot.venueId,
        timeSlotId: slot.id,
        startTime: startDT,
        endTime: endDT,
      };
    }
  }

  return null;
}

async function checkVenueConflictSimple(
  venueId,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  const venue = await prisma.venue.findUnique({ where: { id: venueId } });
  if (!venue) return { valid: false, reason: "场地不存在" };

  const maxConcurrent = venue.maxConcurrentGroups;
  const overlapping = await findOverlappingSchedules(
    prisma,
    venueId,
    startTime,
    endTime,
    excludeScheduleId,
  );

  if (overlapping.length >= maxConcurrent) {
    return { valid: false };
  }

  return { valid: true };
}

async function preemptAndRescheduleWithPlan(
  tx,
  preemptorSchedule,
  preemptionPlans,
  preemptorSession,
) {
  const rescheduledSessions = [];
  const pendingLogs = [];
  const pendingConflictLogs = [];

  for (const plan of preemptionPlans) {
    const target = plan.schedule;
    const targetSession = plan.session;
    const newSlot = plan.newSlot;

    const oldStartTime = target.startTime;
    const oldEndTime = target.endTime;

    let finalNewStartTime = null;
    let finalNewEndTime = null;
    let finalNewVenueId = null;
    let rescheduled = false;

    if (newSlot) {
      await tx.schedule.update({
        where: { id: target.id },
        data: {
          venueId: newSlot.venueId,
          timeSlotId: newSlot.timeSlotId,
          startTime: newSlot.startTime,
          endTime: newSlot.endTime,
          preempted: true,
          preemptedByScheduleId: preemptorSchedule?.id,
          preemptedCount: { increment: 1 },
        },
      });

      finalNewStartTime = newSlot.startTime;
      finalNewEndTime = newSlot.endTime;
      finalNewVenueId = newSlot.venueId;
      rescheduled = true;
      rescheduledSessions.push({
        scheduleId: target.id,
        sessionId: target.sessionId,
        sessionName: targetSession?.name,
        oldVenueId: target.venueId,
        newVenueId: newSlot.venueId,
        oldStartTime,
        oldEndTime,
        newStartTime: newSlot.startTime,
        newEndTime: newSlot.endTime,
      });
    } else {
      await tx.schedule.update({
        where: { id: target.id },
        data: {
          preempted: true,
          preemptedByScheduleId: preemptorSchedule?.id,
          preemptedCount: { increment: 1 },
        },
      });

      await tx.session.update({
        where: { id: target.sessionId },
        data: { status: "PENDING" },
      });

      await tx.schedule.delete({ where: { id: target.id } });

      pendingConflictLogs.push({
        type: "PREEMPTION_NO_SLOT",
        message: `场次 ${targetSession?.name || target.id} 被 ${preemptorSession?.name || "高优先级事件"} 抢占后无法找到新时段，已退回待排状态`,
        sessionId: target.sessionId,
        scheduleId: target.id,
        cause: "PREEMPTION",
      });
    }

    pendingLogs.push({
      preemptorScheduleId: preemptorSchedule?.id || 0,
      preemptedScheduleId: target.id,
      preemptorEventType: preemptorSession?.eventType || "COMPETITION",
      preemptedEventType:
        target.eventType || targetSession?.eventType || "COMPETITION",
      preemptorPriority: preemptorSession?.priority || 2,
      preemptedPriority: target.priority || targetSession?.priority || 2,
      venueId: target.venueId,
      oldStartTime,
      oldEndTime,
      newStartTime: finalNewStartTime,
      newEndTime: finalNewEndTime,
      newVenueId: finalNewVenueId,
      rescheduled,
      note: rescheduled
        ? `已顺延至 ${finalNewVenueId !== target.venueId ? "新场地" : "同场地"} 下一时段`
        : "未找到可用时段，退回待排",
    });
  }

  return { rescheduledSessions, pendingLogs, pendingConflictLogs };
}

async function scheduleSession(sessionId, venueId, timeSlotId, startTime) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { category: true, team: true },
  });
  if (!session) throw new Error("场次不存在");

  const timeSlot = await prisma.venueTimeSlot.findUnique({
    where: { id: timeSlotId },
    include: { venue: true },
  });
  if (!timeSlot) throw new Error("时段不存在");

  if (timeSlot.venueId !== venueId) {
    throw new Error("场地与时段不匹配");
  }

  const startDT = dayjs(startTime);
  const endDT = startDT.add(session.duration, "minute");

  const slotFit = await checkTimeSlotFit(
    timeSlot,
    startDT.toDate(),
    endDT.toDate(),
  );
  if (!slotFit.valid) {
    await logConflict(
      slotFit.type || "TIME_SLOT_OVERFLOW",
      slotFit.reason,
      sessionId,
    );
    throw new Error(slotFit.reason);
  }

  const venueConflict = await checkVenueConflict(
    venueId,
    startDT.toDate(),
    endDT.toDate(),
    null,
    session.eventType,
  );

  let createdSchedule = null;
  let preemptionResult = { preempted: [], rescheduled: [] };

  if (!venueConflict.valid && venueConflict.preemptable) {
    const sortedLowerPriority = (
      venueConflict.lowerPrioritySchedules || []
    ).sort((a, b) => (b.priority || 0) - (a.priority || 0));

    const toPreempt = sortedLowerPriority.slice(0, 1);

    const preemptionPlans = [];
    for (const target of toPreempt) {
      const targetSession = await prisma.session.findUnique({
        where: { id: target.sessionId },
        include: { category: true, team: true },
      });
      const newSlot = await findNextAvailableSlotForScheduleStandalone(
        target,
        false,
      );
      preemptionPlans.push({
        schedule: target,
        session: targetSession,
        newSlot,
      });
    }

    const txResult = await prisma.$transaction(
      async (tx) => {
        const { rescheduledSessions, pendingLogs, pendingConflictLogs } =
          await preemptAndRescheduleWithPlan(
            tx,
            null,
            preemptionPlans,
            session,
          );

        const schedule = await tx.schedule.create({
          data: {
            sessionId,
            venueId,
            timeSlotId,
            startTime: startDT.toDate(),
            endTime: endDT.toDate(),
            eventType: session.eventType,
            priority: session.priority,
          },
          include: {
            session: { include: { category: true, team: true } },
            venue: true,
            timeSlot: true,
          },
        });

        await tx.session.update({
          where: { id: sessionId },
          data: { status: "SCHEDULED" },
        });

        return {
          schedule,
          rescheduledSessions,
          preempted: toPreempt,
          pendingLogs,
          pendingConflictLogs,
        };
      },
      { timeout: 30000 },
    );

    for (const log of txResult.pendingLogs) {
      try {
        await logPreemption(log);
      } catch (e) {}
    }
    for (const clog of txResult.pendingConflictLogs) {
      try {
        await logConflict(
          clog.type,
          clog.message,
          clog.sessionId,
          clog.scheduleId,
          clog.cause,
        );
      } catch (e) {}
    }

    createdSchedule = txResult.schedule;
    preemptionResult = {
      preempted: txResult.preempted.map((p) => ({
        scheduleId: p.id,
        sessionName: p.session?.name,
        eventType: p.eventType,
      })),
      rescheduled: txResult.rescheduledSessions,
    };
  } else if (!venueConflict.valid) {
    await logConflict(venueConflict.type, venueConflict.reason, sessionId);
    throw new Error(venueConflict.reason);
  } else {
    const restCheck = await checkPlayerRest(
      session,
      startDT.toDate(),
      endDT.toDate(),
    );
    if (!restCheck.valid) {
      await logConflict(restCheck.type, restCheck.reason, sessionId);
      throw new Error(restCheck.reason);
    }

    createdSchedule = await prisma.schedule.create({
      data: {
        sessionId,
        venueId,
        timeSlotId,
        startTime: startDT.toDate(),
        endTime: endDT.toDate(),
        eventType: session.eventType,
        priority: session.priority,
      },
      include: {
        session: { include: { category: true, team: true } },
        venue: true,
        timeSlot: true,
      },
    });

    await prisma.session.update({
      where: { id: sessionId },
      data: { status: "SCHEDULED" },
    });
  }

  await checkVenueOverloadAlert(venueId, formatDate(timeSlot.date));

  return {
    schedule: createdSchedule,
    preemption: preemptionResult,
  };
}

async function autoScheduleSession(sessionId) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { category: true, team: true },
  });
  if (!session) throw new Error("场次不存在");

  const existingSchedules = await prisma.schedule.findMany({
    where: { sessionId },
  });
  if (existingSchedules.length > 0) {
    throw new Error("该场次已排程");
  }

  const timeSlots = await prisma.venueTimeSlot.findMany({
    include: { venue: true },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });

  for (const slot of timeSlots) {
    const slotStartMin = timeToMinutes(slot.startTime);
    const slotEndMin = timeToMinutes(slot.endTime);
    const slotDate = formatDate(slot.date);

    for (
      let offset = 0;
      offset <= slotEndMin - slotStartMin - session.duration;
      offset += 5
    ) {
      const tryStartMin = slotStartMin + offset;
      const tryEndMin = tryStartMin + session.duration;
      if (tryEndMin > slotEndMin) break;

      const startTimeStr = minutesToTime(tryStartMin);
      const startDT = parseTime(slotDate, startTimeStr).toDate();
      const endDT = parseTime(slotDate, minutesToTime(tryEndMin)).toDate();

      const slotFit = await checkTimeSlotFit(slot, startDT, endDT);
      if (!slotFit.valid) continue;

      const venueConflict = await checkVenueConflict(
        slot.venueId,
        startDT,
        endDT,
        null,
        session.eventType,
      );

      if (!venueConflict.valid && !venueConflict.preemptable) continue;

      const restCheck = await checkPlayerRest(session, startDT, endDT);
      if (!restCheck.valid) {
        if (!venueConflict.preemptable) continue;
      }

      try {
        return await scheduleSession(
          sessionId,
          slot.venueId,
          slot.id,
          startDT.toISOString(),
        );
      } catch (err) {
        continue;
      }
    }
  }

  await logConflict(
    "NO_AVAILABLE_SLOT",
    `场次${session.name}无法在任何可用时段中排程`,
    sessionId,
  );
  throw new Error("无可用时段，请检查场地容量或场次时长");
}

async function updateSessionDuration(sessionId, newDuration) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { schedules: true },
  });
  if (!session) throw new Error("场次不存在");

  const oldDuration = session.duration;
  const diffMinutes = newDuration - oldDuration;

  if (session.schedules.length === 0) {
    return await prisma.session.update({
      where: { id: sessionId },
      data: { duration: newDuration },
    });
  }

  const affectedSchedules = [];
  for (const sch of session.schedules) {
    affectedSchedules.push(sch);
  }

  const venueDateSet = new Set();
  for (const sch of affectedSchedules) {
    venueDateSet.add(`${sch.venueId}-${formatDate(sch.startTime)}`);
  }

  let rescheduleResult = null;
  await prisma.$transaction(async (tx) => {
    await tx.session.update({
      where: { id: sessionId },
      data: { duration: newDuration },
    });

    for (const sch of affectedSchedules) {
      const newEnd = dayjs(sch.startTime).add(newDuration, "minute");

      const timeSlot = await tx.venueTimeSlot.findUnique({
        where: { id: sch.timeSlotId },
      });
      const slotFit = await checkTimeSlotFitWithTx(
        tx,
        timeSlot,
        sch.startTime,
        newEnd.toDate(),
        sch.id,
      );
      if (!slotFit.valid) {
        throw new Error(
          `场次${session.name}修改时长后超出时段余量: ${slotFit.reason}`,
        );
      }

      const venueConflict = await checkVenueConflictWithTx(
        tx,
        sch.venueId,
        sch.startTime,
        newEnd.toDate(),
        sch.id,
      );
      if (!venueConflict.valid) {
        throw new Error(
          `场次${session.name}修改时长后与其他场次冲突: ${venueConflict.reason}`,
        );
      }

      await tx.schedule.update({
        where: { id: sch.id },
        data: { endTime: newEnd.toDate() },
      });
    }

    rescheduleResult = await rescheduleAfter(affectedSchedules, tx);
    for (const vd of rescheduleResult.affectedVenueDates) {
      venueDateSet.add(`${vd.venueId}-${vd.dateStr}`);
    }

    return true;
  });

  for (const key of venueDateSet) {
    const [venueId, dateStr] = key.split("-");
    try {
      await checkVenueOverloadAlert(parseInt(venueId), dateStr);
    } catch (e) {}
  }

  return {
    updated: true,
    rescheduleDetails: {
      conflictCount: rescheduleResult?.revalidateResult?.conflicts?.length || 0,
      conflicts: rescheduleResult?.revalidateResult?.conflicts || [],
    },
  };
}

async function cancelSession(sessionId) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { schedules: true },
  });
  if (!session) throw new Error("场次不存在");

  const affectedSchedules = [...session.schedules];
  const venueDateSet = new Set();
  for (const sch of affectedSchedules) {
    venueDateSet.add(`${sch.venueId}-${formatDate(sch.startTime)}`);
  }

  let rescheduleResult = null;
  await prisma.$transaction(async (tx) => {
    for (const sch of session.schedules) {
      await tx.schedule.delete({ where: { id: sch.id } });
    }

    await tx.session.update({
      where: { id: sessionId },
      data: { status: "CANCELLED" },
    });

    rescheduleResult = await rescheduleAfter(affectedSchedules, tx);
    for (const vd of rescheduleResult.affectedVenueDates) {
      venueDateSet.add(`${vd.venueId}-${vd.dateStr}`);
    }
  });

  for (const key of venueDateSet) {
    const [venueId, dateStr] = key.split("-");
    try {
      await checkVenueOverloadAlert(parseInt(venueId), dateStr);
    } catch (e) {}
  }

  const conflictCount =
    rescheduleResult?.revalidateResult?.conflicts?.length || 0;
  return {
    message: "场次已取消，后续场次已顺延重排",
    rescheduleDetails: {
      conflictCount,
      conflicts: rescheduleResult?.revalidateResult?.conflicts || [],
    },
  };
}

async function rescheduleAfter(changedSchedules, tx) {
  if (changedSchedules.length === 0)
    return { affectedVenueDates: [], affectedPlayerIds: [] };

  const byVenueAndDate = {};
  for (const sch of changedSchedules) {
    const key = `${sch.venueId}-${formatDate(sch.startTime)}`;
    if (!byVenueAndDate[key]) byVenueAndDate[key] = [];
    byVenueAndDate[key].push(sch);
  }

  const affectedVenueDates = [];
  const affectedScheduleIds = [];
  const rescheduledSessionIds = new Set();

  for (const key of Object.keys(byVenueAndDate)) {
    const [venueId, dateStr] = key.split("-");
    const venueIdNum = parseInt(venueId);
    affectedVenueDates.push({ venueId: venueIdNum, dateStr });

    const timeSlots = await tx.venueTimeSlot.findMany({
      where: { venueId: venueIdNum, date: dayjs(dateStr).toDate() },
    });

    for (const slot of timeSlots) {
      const allInSlot = await tx.schedule.findMany({
        where: { venueId: venueIdNum, timeSlotId: slot.id },
        orderBy: [{ priority: "asc" }, { startTime: "asc" }],
        include: { session: true },
      });

      const venue = await tx.venue.findUnique({ where: { id: venueIdNum } });
      const maxConcurrent = venue.maxConcurrentGroups;

      for (let track = 0; track < maxConcurrent; track++) {
        const trackSchedules = allInSlot.filter(
          (_, i) => i % maxConcurrent === track,
        );

        let cursorEnd = dayjs(slot.date + "T" + slot.startTime);

        for (const sch of trackSchedules) {
          const schStart = dayjs(sch.startTime);
          if (schStart.isBefore(cursorEnd)) {
            const newStart = cursorEnd.toDate();
            const newEnd = cursorEnd
              .add(sch.session.duration, "minute")
              .toDate();

            const slotFit = await checkTimeSlotFitWithTx(
              tx,
              slot,
              newStart,
              newEnd,
              sch.id,
            );
            if (!slotFit.valid) {
              await logAlert(
                "RESCHEDULE_OVERFLOW",
                "warning",
                `顺延重排时场次 ${sch.session.name} 超出时段余量`,
                venueIdNum,
                dayjs(dateStr).toDate(),
                sch.id,
                "PREEMPTION",
              );
              cursorEnd = dayjs(newEnd);
              continue;
            }

            const restCheck = await checkPlayerRestWithTx(
              tx,
              sch.session,
              newStart,
              newEnd,
              sch.id,
            );
            if (!restCheck.valid) {
              await logAlert(
                "RESCHEDULE_REST",
                "warning",
                `顺延重排时场次 ${sch.session.name} 休息间隔不足: ${restCheck.reason}`,
                venueIdNum,
                dayjs(dateStr).toDate(),
                sch.id,
                "PREEMPTION",
              );
            }

            await tx.schedule.update({
              where: { id: sch.id },
              data: { startTime: newStart, endTime: newEnd },
            });
            affectedScheduleIds.push(sch.id);
            if (sch.sessionId) rescheduledSessionIds.add(sch.sessionId);
            cursorEnd = dayjs(newEnd);
          } else {
            cursorEnd = dayjs(sch.endTime);
          }
        }
      }
    }
  }

  const affectedPlayerIds = await collectAffectedPlayerIds(
    tx,
    Array.from(rescheduledSessionIds),
  );
  const revalidateResult = await revalidatePlayerRestGlobal(
    tx,
    affectedPlayerIds,
    affectedScheduleIds,
  );

  return { affectedVenueDates, affectedPlayerIds, revalidateResult };
}

async function collectAffectedPlayerIds(tx, sessionIds) {
  if (sessionIds.length === 0) return [];
  const sessions = await tx.session.findMany({
    where: { id: { in: sessionIds }, teamId: { not: null } },
    select: { teamId: true },
  });
  const teamIds = sessions.map((s) => s.teamId).filter(Boolean);
  if (teamIds.length === 0) return [];
  const members = await tx.teamPlayer.findMany({
    where: { teamId: { in: teamIds } },
    select: { playerId: true },
  });
  return [...new Set(members.map((m) => m.playerId))];
}

async function revalidatePlayerRestGlobal(
  tx,
  playerIds,
  excludedScheduleIds = [],
) {
  if (playerIds.length === 0) return { conflicts: [] };

  const conflicts = [];
  const sessions = await tx.session.findMany({
    where: {
      team: { members: { some: { playerId: { in: playerIds } } } },
      status: "SCHEDULED",
    },
    include: {
      schedules: true,
      category: true,
      team: { include: { members: { include: { player: true } } } },
    },
  });

  const playerScheduleMap = {};
  for (const playerId of playerIds) {
    playerScheduleMap[playerId] = [];
  }

  for (const session of sessions) {
    if (!session.team) continue;
    const sessionPlayerIds = session.team.members.map((m) => m.playerId);
    const relevantPlayers = sessionPlayerIds.filter((pid) =>
      playerIds.includes(pid),
    );
    if (relevantPlayers.length === 0) continue;

    for (const sch of session.schedules) {
      for (const pid of relevantPlayers) {
        playerScheduleMap[pid].push({
          scheduleId: sch.id,
          sessionId: session.id,
          sessionName: session.name,
          startTime: sch.startTime,
          endTime: sch.endTime,
          restInterval: session.category?.restInterval || REST_INTERVAL_DEFAULT,
          playerIds: relevantPlayers,
          teamId: session.teamId,
        });
      }
    }
  }

  for (const playerId of playerIds) {
    const scheduleList = playerScheduleMap[playerId] || [];
    scheduleList.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));

    for (let i = 0; i < scheduleList.length - 1; i++) {
      const curr = scheduleList[i];
      const next = scheduleList[i + 1];
      const currEnd = dayjs(curr.endTime);
      const nextStart = dayjs(next.startTime);
      const restInterval = Math.min(curr.restInterval, next.restInterval);

      if (nextStart.isBefore(currEnd)) {
        const gapMinutes = nextStart.diff(currEnd, "minute");
        const conflict = {
          type: "PLAYER_REST_NEGATIVE",
          playerId,
          schedule1: curr,
          schedule2: next,
          gapMinutes,
          message: `选手场次时间反超，休息间隔为负数(${gapMinutes}分钟): ${curr.sessionName}(${dayjs(curr.startTime).format("HH:mm")}-${dayjs(curr.endTime).format("HH:mm")}) vs ${next.sessionName}(${dayjs(next.startTime).format("HH:mm")}-${dayjs(next.endTime).format("HH:mm")})`,
        };
        conflicts.push(conflict);
        await logConflict(
          "PLAYER_REST_NEGATIVE",
          conflict.message,
          curr.sessionId,
          curr.scheduleId,
          "RESCHEDULE",
        );
        await logAlert(
          "PLAYER_REST_NEGATIVE",
          "error",
          conflict.message,
          null,
          dayjs(curr.startTime).startOf("day").toDate(),
          curr.scheduleId,
          "RESCHEDULE",
        );
        continue;
      }

      const gapMinutes = nextStart.diff(currEnd, "minute");
      if (gapMinutes < restInterval) {
        const conflict = {
          type: "PLAYER_REST_INSUFFICIENT",
          playerId,
          schedule1: curr,
          schedule2: next,
          gapMinutes,
          requiredMinutes: restInterval,
          message: `选手休息间隔不足: 仅${gapMinutes}分钟，需${restInterval}分钟 - ${curr.sessionName}(${dayjs(curr.startTime).format("HH:mm")}-${dayjs(curr.endTime).format("HH:mm")}) vs ${next.sessionName}(${dayjs(next.startTime).format("HH:mm")}-${dayjs(next.endTime).format("HH:mm")})`,
        };
        conflicts.push(conflict);
        await logConflict(
          "PLAYER_REST_INSUFFICIENT",
          conflict.message,
          curr.sessionId,
          curr.scheduleId,
          "RESCHEDULE",
        );
        await logAlert(
          "PLAYER_REST_INSUFFICIENT",
          "warning",
          conflict.message,
          null,
          dayjs(curr.startTime).startOf("day").toDate(),
          curr.scheduleId,
          "RESCHEDULE",
        );
      }
    }
  }

  return { conflicts };
}

async function checkVenueOverloadAlert(venueId, dateStr) {
  const venue = await prisma.venue.findUnique({ where: { id: venueId } });
  if (!venue) return { utilizationRate: 0, isOverloaded: false };

  const timeSlots = await prisma.venueTimeSlot.findMany({
    where: { venueId, date: dayjs(dateStr).toDate() },
  });

  let totalSlotMinutes = 0;
  let usedMinutes = 0;

  for (const slot of timeSlots) {
    const slotMin = getSlotDurationMinutes(slot);
    totalSlotMinutes += slotMin * venue.maxConcurrentGroups;

    const schedules = await prisma.schedule.findMany({
      where: { venueId, timeSlotId: slot.id },
    });
    for (const sch of schedules) {
      usedMinutes += minutesBetween(sch.startTime, sch.endTime);
    }
  }

  const utilizationRate =
    totalSlotMinutes > 0 ? usedMinutes / totalSlotMinutes : 0;
  const isOverloaded = utilizationRate >= VENUE_OVERLOAD_THRESHOLD;

  const recentOverloadAlert = await prisma.alertLog.findFirst({
    where: {
      venueId,
      date: dayjs(dateStr).startOf("day").toDate(),
      type: "VENUE_OVERLOAD",
    },
    orderBy: { createdAt: "desc" },
  });

  if (isOverloaded) {
    await logAlert(
      "VENUE_OVERLOAD",
      "warning",
      `场地 ${venue.name} 在 ${dateStr} 利用率达 ${(utilizationRate * 100).toFixed(1)}%，接近满载`,
      venueId,
      dayjs(dateStr).toDate(),
    );
  } else if (
    recentOverloadAlert &&
    utilizationRate < VENUE_OVERLOAD_THRESHOLD
  ) {
    await logAlert(
      "VENUE_OVERLOAD_RELEASED",
      "info",
      `场地 ${venue.name} 在 ${dateStr} 利用率已降至 ${(utilizationRate * 100).toFixed(1)}%，过载状态解除，已释放空位`,
      venueId,
      dayjs(dateStr).toDate(),
      null,
      "RESCHEDULE",
    );
  }

  if (totalSlotMinutes === 0) {
    await logAlert(
      "NO_TIME_SLOT",
      "error",
      `场地 ${venue.name} 在 ${dateStr} 无可用时段`,
      venueId,
      dayjs(dateStr).toDate(),
    );
  }

  return { utilizationRate, isOverloaded, usedMinutes, totalSlotMinutes };
}

module.exports = {
  scheduleSession,
  autoScheduleSession,
  updateSessionDuration,
  cancelSession,
  checkVenueConflict,
  checkVenueConflictWithTx,
  checkPlayerRest,
  checkPlayerRestWithTx,
  checkTimeSlotFit,
  checkTimeSlotFitWithTx,
  logConflict,
  logAlert,
  logPreemption,
  checkVenueOverloadAlert,
  rescheduleAfter,
  getEventTypePriority,
  EVENT_TYPE_PRIORITY,
  EVENT_TYPE_LABEL,
};
