-- CreateTable
CREATE TABLE "PreemptionLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "preemptorScheduleId" INTEGER NOT NULL,
    "preemptedScheduleId" INTEGER NOT NULL,
    "preemptorEventType" TEXT NOT NULL,
    "preemptedEventType" TEXT NOT NULL,
    "preemptorPriority" INTEGER NOT NULL,
    "preemptedPriority" INTEGER NOT NULL,
    "venueId" INTEGER NOT NULL,
    "oldStartTime" DATETIME NOT NULL,
    "oldEndTime" DATETIME NOT NULL,
    "newStartTime" DATETIME,
    "newEndTime" DATETIME,
    "newVenueId" INTEGER,
    "rescheduled" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AlertLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "type" TEXT NOT NULL,
    "cause" TEXT NOT NULL DEFAULT 'NORMAL',
    "level" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "venueId" INTEGER,
    "date" DATETIME,
    "scheduleId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_AlertLog" ("createdAt", "date", "id", "level", "message", "type", "venueId") SELECT "createdAt", "date", "id", "level", "message", "type", "venueId" FROM "AlertLog";
DROP TABLE "AlertLog";
ALTER TABLE "new_AlertLog" RENAME TO "AlertLog";
CREATE TABLE "new_ConflictLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "type" TEXT NOT NULL,
    "cause" TEXT NOT NULL DEFAULT 'NORMAL',
    "message" TEXT NOT NULL,
    "sessionId" INTEGER,
    "scheduleId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_ConflictLog" ("createdAt", "id", "message", "sessionId", "type") SELECT "createdAt", "id", "message", "sessionId", "type" FROM "ConflictLog";
DROP TABLE "ConflictLog";
ALTER TABLE "new_ConflictLog" RENAME TO "ConflictLog";
CREATE TABLE "new_EventCategory" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "eventType" TEXT NOT NULL DEFAULT 'COMPETITION',
    "priority" INTEGER NOT NULL DEFAULT 2,
    "defaultDuration" INTEGER NOT NULL DEFAULT 10,
    "restInterval" INTEGER NOT NULL DEFAULT 20,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_EventCategory" ("createdAt", "defaultDuration", "id", "name", "restInterval", "type") SELECT "createdAt", "defaultDuration", "id", "name", "restInterval", "type" FROM "EventCategory";
DROP TABLE "EventCategory";
ALTER TABLE "new_EventCategory" RENAME TO "EventCategory";
CREATE TABLE "new_Schedule" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sessionId" INTEGER NOT NULL,
    "venueId" INTEGER NOT NULL,
    "timeSlotId" INTEGER NOT NULL,
    "startTime" DATETIME NOT NULL,
    "endTime" DATETIME NOT NULL,
    "eventType" TEXT NOT NULL DEFAULT 'COMPETITION',
    "priority" INTEGER NOT NULL DEFAULT 2,
    "preempted" BOOLEAN NOT NULL DEFAULT false,
    "preemptedByScheduleId" INTEGER,
    "preemptedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Schedule_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Schedule_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Schedule_timeSlotId_fkey" FOREIGN KEY ("timeSlotId") REFERENCES "VenueTimeSlot" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Schedule" ("createdAt", "endTime", "id", "sessionId", "startTime", "timeSlotId", "updatedAt", "venueId") SELECT "createdAt", "endTime", "id", "sessionId", "startTime", "timeSlotId", "updatedAt", "venueId" FROM "Schedule";
DROP TABLE "Schedule";
ALTER TABLE "new_Schedule" RENAME TO "Schedule";
CREATE INDEX "Schedule_venueId_startTime_idx" ON "Schedule"("venueId", "startTime");
CREATE INDEX "Schedule_sessionId_idx" ON "Schedule"("sessionId");
CREATE INDEX "Schedule_eventType_idx" ON "Schedule"("eventType");
CREATE INDEX "Schedule_priority_idx" ON "Schedule"("priority");
CREATE TABLE "new_Session" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "categoryId" INTEGER NOT NULL,
    "teamId" INTEGER,
    "eventType" TEXT NOT NULL DEFAULT 'COMPETITION',
    "priority" INTEGER NOT NULL DEFAULT 2,
    "duration" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Session_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "EventCategory" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Session_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Session" ("categoryId", "createdAt", "duration", "id", "name", "status", "teamId", "updatedAt") SELECT "categoryId", "createdAt", "duration", "id", "name", "status", "teamId", "updatedAt" FROM "Session";
DROP TABLE "Session";
ALTER TABLE "new_Session" RENAME TO "Session";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "PreemptionLog_venueId_idx" ON "PreemptionLog"("venueId");

-- CreateIndex
CREATE INDEX "PreemptionLog_preemptorScheduleId_idx" ON "PreemptionLog"("preemptorScheduleId");

-- CreateIndex
CREATE INDEX "PreemptionLog_preemptedScheduleId_idx" ON "PreemptionLog"("preemptedScheduleId");
