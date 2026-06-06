const dayjs = require("dayjs");

function parseTime(dateStr, timeStr) {
  return dayjs(`${dateStr} ${timeStr}`, "YYYY-MM-DD HH:mm");
}

function timeToMinutes(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

function minutesToTime(minutes) {
  const h = Math.floor(minutes / 60)
    .toString()
    .padStart(2, "0");
  const m = (minutes % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

function getSlotDurationMinutes(timeSlot) {
  const startMin = timeToMinutes(timeSlot.startTime);
  const endMin = timeToMinutes(timeSlot.endTime);
  return endMin - startMin;
}

function formatDateTime(dt) {
  return dayjs(dt).format("YYYY-MM-DD HH:mm");
}

function formatDate(dt) {
  return dayjs(dt).format("YYYY-MM-DD");
}

function addMinutesToDateTimeSlot(dateStr, startTimeStr, minutes) {
  const startMin = timeToMinutes(startTimeStr) + minutes;
  return {
    date: dateStr,
    time: minutesToTime(startMin),
  };
}

function minutesBetween(dt1, dt2) {
  return Math.abs(dayjs(dt1).diff(dayjs(dt2), "minute"));
}

module.exports = {
  parseTime,
  timeToMinutes,
  minutesToTime,
  getSlotDurationMinutes,
  formatDateTime,
  formatDate,
  addMinutesToDateTimeSlot,
  minutesBetween,
};
