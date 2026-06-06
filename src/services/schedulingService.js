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

async function logConflict(type, message, sessionId = null) {
  await prisma.conflictLog.create({
    data: { type, message, sessionId },
  });
}

async function logAlert(type, level, message, venueId = null, date = null) {
  await prisma.alertLog.create({
    data: { type, level, message, venueId, date },
  });
}

async function getTeamPlayerIds(teamId) {
  const members = await prisma.teamPlayer.findMany({
    where: { teamId },
    select: { playerId: true },
  });
  return members.map((m) => m.playerId);
}

async function checkVenueConflict(
  venueId,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  const venue = await prisma.venue.findUnique({ where: { id: venueId } });
  if (!venue) return { valid: false, reason: "场地不存在" };

  const maxConcurrent = venue.maxConcurrentGroups;

  const overlapping = await prisma.schedule.findMany({
    where: {
      venueId,
      id: excludeScheduleId ? { not: excludeScheduleId } : undefined,
      AND: [{ startTime: { lt: endTime } }, { endTime: { gt: startTime } }],
    },
  });

  if (overlapping.length >= maxConcurrent) {
    return {
      valid: false,
      reason: `场地${venue.name}该时段已同时安排${overlapping.length}个场次，已达最大并发数${maxConcurrent}`,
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
  const playerIds = await getTeamPlayerIds(session.teamId);
  if (playerIds.length === 0) return { valid: true };

  const category = await prisma.eventCategory.findUnique({
    where: { id: session.categoryId },
  });
  const restInterval = category?.restInterval || REST_INTERVAL_DEFAULT;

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

  for (const s of allSessionsForPlayers) {
    for (const sch of s.schedules) {
      if (excludeScheduleId && sch.id === excludeScheduleId) continue;

      const beforeGap = minutesBetween(sch.endTime, startTime);
      const afterGap = minutesBetween(endTime, sch.startTime);

      if (startTime < sch.endTime && endTime > sch.startTime) {
        const commonPlayers = await getCommonPlayers(session.teamId, s.teamId);
        return {
          valid: false,
          reason: `选手 ${commonPlayers.map((p) => p.name).join(", ")} 的场次时间完全重叠`,
          type: "PLAYER_REST",
        };
      }

      if (startTime >= sch.endTime && beforeGap < restInterval) {
        const commonPlayers = await getCommonPlayers(session.teamId, s.teamId);
        return {
          valid: false,
          reason: `选手 ${commonPlayers.map((p) => p.name).join(", ")} 比赛间隔仅${beforeGap}分钟，不足${restInterval}分钟休息间隔`,
          type: "PLAYER_REST",
        };
      }

      if (endTime <= sch.startTime && afterGap < restInterval) {
        const commonPlayers = await getCommonPlayers(session.teamId, s.teamId);
        return {
          valid: false,
          reason: `选手 ${commonPlayers.map((p) => p.name).join(", ")} 比赛间隔仅${afterGap}分钟，不足${restInterval}分钟休息间隔`,
          type: "PLAYER_REST",
        };
      }
    }
  }

  return { valid: true };
}

async function getCommonPlayers(teamId1, teamId2) {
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

function checkTimeSlotFit(timeSlot, startTime, endTime) {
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

  if (sessionStartMin < slotStartMin || sessionEndMin > slotEndMin) {
    return {
      valid: false,
      reason: `场次时长(${sessionEndMin - sessionStartMin}分钟)超出时段余量(${slotEndMin - slotStartMin}分钟)`,
      type: "TIME_SLOT_OVERFLOW",
    };
  }

  return { valid: true };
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

  const slotFit = checkTimeSlotFit(timeSlot, startDT.toDate(), endDT.toDate());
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
  );
  if (!venueConflict.valid) {
    await logConflict(venueConflict.type, venueConflict.reason, sessionId);
    throw new Error(venueConflict.reason);
  }

  const restCheck = await checkPlayerRest(
    session,
    startDT.toDate(),
    endDT.toDate(),
  );
  if (!restCheck.valid) {
    await logConflict(restCheck.type, restCheck.reason, sessionId);
    throw new Error(restCheck.reason);
  }

  const schedule = await prisma.schedule.create({
    data: {
      sessionId,
      venueId,
      timeSlotId,
      startTime: startDT.toDate(),
      endTime: endDT.toDate(),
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

  await checkVenueOverloadAlert(venueId, formatDate(timeSlot.date));

  return schedule;
}

async function autoScheduleSession(sessionId) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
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

    const existingInSlot = await prisma.schedule.findMany({
      where: {
        venueId: slot.venueId,
        timeSlotId: slot.id,
      },
      orderBy: { startTime: "asc" },
    });

    let candidateStart = slotStartMin;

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

      const venueConflict = await checkVenueConflict(
        slot.venueId,
        startDT,
        endDT,
      );
      if (!venueConflict.valid) continue;

      const restCheck = await checkPlayerRest(session, startDT, endDT);
      if (!restCheck.valid) continue;

      return await scheduleSession(
        sessionId,
        slot.venueId,
        slot.id,
        startDT.toISOString(),
      );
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

  const tx = await prisma.$transaction(async (tx) => {
    await tx.session.update({
      where: { id: sessionId },
      data: { duration: newDuration },
    });

    for (const sch of affectedSchedules) {
      const newEnd = dayjs(sch.startTime).add(newDuration, "minute");

      const timeSlot = await tx.venueTimeSlot.findUnique({
        where: { id: sch.timeSlotId },
      });
      const slotFit = checkTimeSlotFit(
        timeSlot,
        sch.startTime,
        newEnd.toDate(),
      );
      if (!slotFit.valid) {
        throw new Error(
          `场次${session.name}修改时长后超出时段余量: ${slotFit.reason}`,
        );
      }

      const venueConflict = await checkVenueConflict(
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

    await rescheduleAfter(affectedSchedules, tx);

    return true;
  });

  return tx;
}

async function cancelSession(sessionId) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { schedules: true },
  });
  if (!session) throw new Error("场次不存在");

  const affectedSchedules = [...session.schedules];

  await prisma.$transaction(async (tx) => {
    for (const sch of session.schedules) {
      await tx.schedule.delete({ where: { id: sch.id } });
    }

    await tx.session.update({
      where: { id: sessionId },
      data: { status: "CANCELLED" },
    });

    await rescheduleAfter(affectedSchedules, tx);
  });

  return { message: "场次已取消，后续场次已顺延重排" };
}

async function rescheduleAfter(changedSchedules, tx) {
  if (changedSchedules.length === 0) return;

  const byVenueAndDate = {};
  for (const sch of changedSchedules) {
    const key = `${sch.venueId}-${formatDate(sch.startTime)}`;
    if (!byVenueAndDate[key]) byVenueAndDate[key] = [];
    byVenueAndDate[key].push(sch);
  }

  for (const key of Object.keys(byVenueAndDate)) {
    const [venueId, dateStr] = key.split("-");
    const venueIdNum = parseInt(venueId);

    const timeSlots = await tx.venueTimeSlot.findMany({
      where: { venueId: venueIdNum, date: dayjs(dateStr).toDate() },
    });

    for (const slot of timeSlots) {
      const allInSlot = await tx.schedule.findMany({
        where: { venueId: venueIdNum, timeSlotId: slot.id },
        orderBy: { startTime: "asc" },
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

            const slotFit = checkTimeSlotFit(slot, newStart, newEnd);
            if (!slotFit.valid) {
              await logAlert(
                "RESCHEDULE_OVERFLOW",
                "warning",
                `顺延重排时场次 ${sch.session.name} 超出时段余量`,
                venueIdNum,
                dayjs(dateStr).toDate(),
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
              );
            }

            await tx.schedule.update({
              where: { id: sch.id },
              data: { startTime: newStart, endTime: newEnd },
            });
            cursorEnd = dayjs(newEnd);
          } else {
            cursorEnd = dayjs(sch.endTime);
          }
        }
      }
    }
  }
}

async function checkPlayerRestWithTx(
  tx,
  session,
  startTime,
  endTime,
  excludeScheduleId = null,
) {
  const playerIds = await getTeamPlayerIdsWithTx(tx, session.teamId);
  if (playerIds.length === 0) return { valid: true };

  const category = await tx.eventCategory.findUnique({
    where: { id: session.categoryId },
  });
  const restInterval = category?.restInterval || REST_INTERVAL_DEFAULT;

  const allSessions = await tx.session.findMany({
    where: {
      team: {
        members: { some: { playerId: { in: playerIds } } },
      },
      id: { not: session.id },
    },
    include: { schedules: true },
  });

  for (const s of allSessions) {
    for (const sch of s.schedules) {
      if (excludeScheduleId && sch.id === excludeScheduleId) continue;

      if (startTime < sch.endTime && endTime > sch.startTime) {
        return {
          valid: false,
          reason: "与其他场次时间重叠",
          type: "PLAYER_REST",
        };
      }

      const beforeGap = minutesBetween(sch.endTime, startTime);
      const afterGap = minutesBetween(endTime, sch.startTime);

      if (startTime >= sch.endTime && beforeGap < restInterval) {
        return {
          valid: false,
          reason: `休息间隔仅${beforeGap}分钟`,
          type: "PLAYER_REST",
        };
      }
      if (endTime <= sch.startTime && afterGap < restInterval) {
        return {
          valid: false,
          reason: `休息间隔仅${afterGap}分钟`,
          type: "PLAYER_REST",
        };
      }
    }
  }

  return { valid: true };
}

async function getTeamPlayerIdsWithTx(tx, teamId) {
  const members = await tx.teamPlayer.findMany({
    where: { teamId },
    select: { playerId: true },
  });
  return members.map((m) => m.playerId);
}

async function checkVenueOverloadAlert(venueId, dateStr) {
  const venue = await prisma.venue.findUnique({ where: { id: venueId } });
  if (!venue) return;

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

  if (
    totalSlotMinutes > 0 &&
    usedMinutes / totalSlotMinutes >= VENUE_OVERLOAD_THRESHOLD
  ) {
    await logAlert(
      "VENUE_OVERLOAD",
      "warning",
      `场地 ${venue.name} 在 ${dateStr} 利用率达 ${((usedMinutes / totalSlotMinutes) * 100).toFixed(1)}%，接近满载`,
      venueId,
      dayjs(dateStr).toDate(),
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
}

module.exports = {
  scheduleSession,
  autoScheduleSession,
  updateSessionDuration,
  cancelSession,
  checkVenueConflict,
  checkPlayerRest,
  checkTimeSlotFit,
  logConflict,
  logAlert,
  checkVenueOverloadAlert,
  rescheduleAfter,
};
