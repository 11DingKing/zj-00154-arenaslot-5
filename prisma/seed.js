const path = require("path");
const dotenv = require("dotenv");
dotenv.config({ path: path.resolve(__dirname, "..", ".env") });
process.chdir(path.resolve(__dirname, ".."));

const prisma = require("../src/utils/prisma");
const { autoScheduleSession } = require("../src/services/schedulingService");
const dayjs = require("dayjs");

async function seed() {
  console.log("开始填充种子数据...");

  await prisma.conflictLog.deleteMany();
  await prisma.alertLog.deleteMany();
  await prisma.preemptionLog.deleteMany();
  await prisma.schedule.deleteMany();
  await prisma.session.deleteMany();
  await prisma.teamPlayer.deleteMany();
  await prisma.team.deleteMany();
  await prisma.venueTimeSlot.deleteMany();
  await prisma.venue.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventCategory.deleteMany();

  console.log("已清理旧数据");

  const categories = await prisma.eventCategory.createManyAndReturn({
    data: [
      {
        name: "规定套路男子组",
        type: "REGULAR_MALE",
        eventType: "COMPETITION",
        priority: 2,
        defaultDuration: 8,
        restInterval: 20,
      },
      {
        name: "规定套路女子组",
        type: "REGULAR_FEMALE",
        eventType: "COMPETITION",
        priority: 2,
        defaultDuration: 8,
        restInterval: 20,
      },
      {
        name: "自编套路集体",
        type: "SELF_COLLECTIVE",
        eventType: "COMPETITION",
        priority: 2,
        defaultDuration: 12,
        restInterval: 30,
      },
      {
        name: "自编套路双人",
        type: "SELF_PAIR",
        eventType: "COMPETITION",
        priority: 2,
        defaultDuration: 10,
        restInterval: 25,
      },
      {
        name: "颁奖仪式",
        type: "AWARD_CEREMONY",
        eventType: "AWARD",
        priority: 1,
        defaultDuration: 20,
        restInterval: 0,
      },
      {
        name: "热身彩排",
        type: "WARMUP_REHEARSAL",
        eventType: "WARMUP",
        priority: 3,
        defaultDuration: 15,
        restInterval: 0,
      },
    ],
  });
  console.log(`创建了 ${categories.length} 个项目类别`);

  const malePlayers = await Promise.all(
    [
      "张伟",
      "李强",
      "王磊",
      "赵军",
      "刘洋",
      "陈鹏",
      "孙浩",
      "周涛",
      "吴斌",
      "郑凯",
    ].map((name) => prisma.player.create({ data: { name, gender: "MALE" } })),
  );
  const femalePlayers = await Promise.all(
    [
      "王芳",
      "李娜",
      "张丽",
      "刘敏",
      "陈静",
      "杨雪",
      "赵琳",
      "黄丽",
      "周燕",
      "吴娟",
    ].map((name) => prisma.player.create({ data: { name, gender: "FEMALE" } })),
  );
  console.log(`创建了 ${malePlayers.length + femalePlayers.length} 名选手`);

  const venues = await prisma.venue.createManyAndReturn({
    data: [
      { name: "济宁市奥体中心主馆A场地", maxConcurrentGroups: 2 },
      { name: "济宁市奥体中心主馆B场地", maxConcurrentGroups: 1 },
      { name: "济宁市体育中心训练馆", maxConcurrentGroups: 1 },
    ],
  });
  console.log(`创建了 ${venues.length} 块场地`);

  const days = ["2026-06-10", "2026-06-11", "2026-06-12"];
  const timeSlotsData = [];
  for (const venue of venues) {
    for (const day of days) {
      timeSlotsData.push({
        venueId: venue.id,
        date: new Date(day),
        startTime: "08:30",
        endTime: "12:00",
      });
      timeSlotsData.push({
        venueId: venue.id,
        date: new Date(day),
        startTime: "14:00",
        endTime: "17:30",
      });
    }
  }
  const timeSlots = await prisma.venueTimeSlot.createManyAndReturn({
    data: timeSlotsData,
  });
  console.log(`创建了 ${timeSlots.length} 个时段`);

  const catMale = categories.find((c) => c.type === "REGULAR_MALE");
  const catFemale = categories.find((c) => c.type === "REGULAR_FEMALE");
  const catCollective = categories.find((c) => c.type === "SELF_COLLECTIVE");
  const catPair = categories.find((c) => c.type === "SELF_PAIR");
  const catAward = categories.find((c) => c.eventType === "AWARD");
  const catWarmup = categories.find((c) => c.eventType === "WARMUP");

  const teams = [];

  for (let i = 0; i < 5; i++) {
    const team = await prisma.team.create({
      data: {
        name: `男子规定套路${i + 1}队`,
        categoryId: catMale.id,
        members: {
          create: [
            { playerId: malePlayers[i * 2].id },
            { playerId: malePlayers[i * 2 + 1].id },
          ],
        },
      },
    });
    teams.push(team);
  }

  for (let i = 0; i < 5; i++) {
    const team = await prisma.team.create({
      data: {
        name: `女子规定套路${i + 1}队`,
        categoryId: catFemale.id,
        members: {
          create: [
            { playerId: femalePlayers[i * 2].id },
            { playerId: femalePlayers[i * 2 + 1].id },
          ],
        },
      },
    });
    teams.push(team);
  }

  for (let i = 0; i < 3; i++) {
    const team = await prisma.team.create({
      data: {
        name: `集体自编${i + 1}队`,
        categoryId: catCollective.id,
        members: {
          create: [
            { playerId: malePlayers[i].id },
            { playerId: malePlayers[i + 3].id },
            { playerId: femalePlayers[i].id },
            { playerId: femalePlayers[i + 3].id },
          ],
        },
      },
    });
    teams.push(team);
  }

  for (let i = 0; i < 4; i++) {
    const team = await prisma.team.create({
      data: {
        name: `双人自编${i + 1}组`,
        categoryId: catPair.id,
        members: {
          create: [
            { playerId: malePlayers[i + 1].id },
            { playerId: femalePlayers[i + 2].id },
          ],
        },
      },
    });
    teams.push(team);
  }
  console.log(`创建了 ${teams.length} 支参赛组合`);

  const sessions = [];
  for (const team of teams) {
    const cat = categories.find((c) => c.id === team.categoryId);
    const session = await prisma.session.create({
      data: {
        name: `${team.name}-${cat.name}`,
        categoryId: team.categoryId,
        teamId: team.id,
        eventType: cat.eventType,
        priority: cat.priority,
        duration: cat.defaultDuration,
        status: "PENDING",
      },
    });
    sessions.push(session);
  }

  const awardDays = ["2026-06-10", "2026-06-11", "2026-06-12"];
  for (const day of awardDays) {
    const session = await prisma.session.create({
      data: {
        name: `${day} 颁奖仪式`,
        categoryId: catAward.id,
        teamId: null,
        eventType: catAward.eventType,
        priority: catAward.priority,
        duration: catAward.defaultDuration,
        status: "PENDING",
      },
    });
    sessions.push(session);
  }

  for (let i = 0; i < 4; i++) {
    const session = await prisma.session.create({
      data: {
        name: `热身彩排-${i + 1}`,
        categoryId: catWarmup.id,
        teamId: null,
        eventType: catWarmup.eventType,
        priority: catWarmup.priority,
        duration: catWarmup.defaultDuration,
        status: "PENDING",
      },
    });
    sessions.push(session);
  }

  console.log(`创建了 ${sessions.length} 个场次`);

  console.log("开始自动排程(按优先级)...");
  const sortedSessions = [...sessions].sort(
    (a, b) => (a.priority || 2) - (b.priority || 2),
  );
  const scheduled = [];
  const failed = [];

  for (const session of sortedSessions) {
    try {
      const result = await autoScheduleSession(session.id);
      scheduled.push(result);
    } catch (err) {
      failed.push({
        sessionId: session.id,
        sessionName: session.name,
        eventType: session.eventType,
        error: err.message,
      });
    }
  }

  console.log(`成功排程: ${scheduled.length} 个场次`);
  if (failed.length > 0) {
    console.log(`排程失败: ${failed.length} 个场次`);
    console.log(failed);
  }

  console.log("种子数据填充完成！");
}

seed()
  .catch((err) => {
    console.error("种子数据填充失败:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
