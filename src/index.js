const express = require("express");
const cors = require("cors");

const venuesRouter = require("./routes/venues");
const playersRouter = require("./routes/players");
const categoriesRouter = require("./routes/categories");
const teamsRouter = require("./routes/teams");
const sessionsRouter = require("./routes/sessions");
const schedulesRouter = require("./routes/schedules");
const statsRouter = require("./routes/stats");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.json({
    name: "济宁武术比赛赛程编排系统",
    version: "1.0.0",
    endpoints: {
      venues: "/api/venues",
      players: "/api/players",
      categories: "/api/categories",
      teams: "/api/teams",
      sessions: "/api/sessions",
      schedules: "/api/schedules",
      stats: "/api/stats",
    },
  });
});

app.use("/api/venues", venuesRouter);
app.use("/api/players", playersRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/teams", teamsRouter);
app.use("/api/sessions", sessionsRouter);
app.use("/api/schedules", schedulesRouter);
app.use("/api/stats", statsRouter);

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: err.message || "服务器内部错误" });
});

app.listen(PORT, () => {
  console.log(`济宁比赛赛程编排服务已启动: http://localhost:${PORT}`);
});

module.exports = app;
