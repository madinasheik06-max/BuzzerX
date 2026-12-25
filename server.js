
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const fs = require("fs");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@buzzerx.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "BuzzerX@2026";
const DURATION = 30;
const DATA_FILE = path.join(__dirname, "buzzerx-data.json");

app.use(express.static(path.join(__dirname, "public")));

function createBatch(number) {
  return {
    id: `batch-${number}`,
    name: `Batch ${number}`,
    participants: [],
    questions: [],
    currentRound: null
  };
}

function loadData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const saved = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      if (saved.batches && saved.batches.length) return saved;
    }
  } catch (error) {
    console.error("Data loading error:", error);
  }

  return {
    batches: [createBatch(1)],
    activeBatchId: "batch-1",
    nextBatchNumber: 2
  };
}

const database = loadData();

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(database, null, 2));
}

function getBatch(id) {
  return database.batches.find(batch => batch.id === id);
}

function getActiveBatch() {
  return getBatch(database.activeBatchId);
}

function getRound(batch) {
  if (!batch) return null;
  return batch.currentRound;
}

function getPress(batch, participantId) {
  const round = getRound(batch);
  return round?.presses.find(p => p.participantId === participantId) || null;
}

function publicState(batch, socket) {
  const round = getRound(batch);
  const press = socket.data.participantId &&
    socket.data.participantBatchId === batch.id
      ? getPress(batch, socket.data.participantId)
      : null;

  return {
    batchId: batch.id,
    batchName: batch.name,
    questionNumber: round?.questionNumber || null,
    active: Boolean(round?.active && round.deadline > Date.now()),
    deadline: round?.active ? round.deadline : null,
    alreadyPressed: Boolean(press),
    myRank: press?.rank || null
  };
}

function broadcastState() {
  io.sockets.sockets.forEach(socket => {
    const batch = getActiveBatch();
    if (batch) socket.emit("gameState", publicState(batch, socket));
  });
}

function adminData(batch) {
  return {
    batchId: batch.id,
    batchName: batch.name,
    batches: database.batches.map(b => ({
      id: b.id,
      name: b.name
    })),
    participants: batch.participants,
    currentRound: batch.currentRound,
    questions: batch.questions
  };
}

function sendAdminData(socket) {
  if (!socket.data.isAdmin) return;

  const batch = getBatch(socket.data.selectedBatchId);
  if (batch) socket.emit("adminData", adminData(batch));
}

function sendAllAdminData() {
  io.sockets.sockets.forEach(socket => {
    if (socket.data.isAdmin) sendAdminData(socket);
  });
}

let roundTimer = null;

function finishRound(batch) {
  if (!batch?.currentRound) return;

  batch.currentRound.active = false;
  batch.currentRound.finishedAt = new Date().toISOString();
  saveData();

  if (roundTimer) {
    clearTimeout(roundTimer);
    roundTimer = null;
  }

  broadcastState();
  sendAllAdminData();
}

function scheduleRoundTimer(batch) {
  if (roundTimer) clearTimeout(roundTimer);

  const round = batch.currentRound;
  if (!round || !round.active) return;

  const remaining = Math.max(0, round.deadline - Date.now());

  roundTimer = setTimeout(() => {
    const currentBatch = getBatch(batch.id);
    if (
      currentBatch?.currentRound?.active &&
      currentBatch.currentRound.deadline <= Date.now()
    ) {
      finishRound(currentBatch);
    }
  }, remaining);
}

function csvEscape(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

io.on("connection", socket => {
  console.log("Connected:", socket.id);

  const activeBatch = getActiveBatch();
  if (activeBatch) {
    socket.emit("gameState", publicState(activeBatch, socket));
  }

  // PARTICIPANT REGISTRATION
  socket.on("register", (details, callback) => {
    try {
      const batch = getActiveBatch();

      if (!batch) {
        return callback?.({ success: false, message: "No active batch." });
      }

      const name = String(details?.name || "").trim();
      const college = String(details?.college || "").trim();
      const rollNo = String(details?.rollNo || "").trim();

      if (!name || !college || !rollNo) {
        return callback?.({
          success: false,
          message: "Please fill all details."
        });
      }

      const duplicate = batch.participants.find(
        p => p.rollNo.toLowerCase() === rollNo.toLowerCase()
      );

      if (duplicate) {
        return callback?.({
          success: false,
          message: "This roll number is already registered in this batch."
        });
      }

      const participant = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        college,
        rollNo,
        registeredAt: new Date().toISOString()
      };

      batch.participants.push(participant);

      socket.data.participantId = participant.id;
      socket.data.participantBatchId = batch.id;

      saveData();

      callback?.({
        success: true,
        participant,
        batchId: batch.id,
        batchName: batch.name
      });

      broadcastState();
      sendAllAdminData();
    } catch (error) {
      console.error(error);
      callback?.({ success: false, message: "Registration error." });
    }
  });

  // RESTORE REGISTRATION AFTER RECONNECT
  socket.on("resumeRegistration", (details, callback) => {
    const batch = getBatch(details?.batchId);

    const participant = batch?.participants.find(
      p => p.rollNo.toLowerCase() ===
        String(details?.rollNo || "").trim().toLowerCase()
    );

    if (!participant) {
      return callback?.({ success: false });
    }

    socket.data.participantId = participant.id;
    socket.data.participantBatchId = batch.id;

    callback?.({
      success: true,
      participant,
      batchId: batch.id,
      batchName: batch.name
    });

    const active = getActiveBatch();
    if (active) socket.emit("gameState", publicState(active, socket));
  });

  // GET CURRENT GAME STATE
  socket.on("gameState", () => {
    const batch = getActiveBatch();
    if (batch) socket.emit("gameState", publicState(batch, socket));
  });

  // GET PARTICIPANT'S RANK
  socket.on("getMyRank", callback => {
    const batch = getBatch(socket.data.participantBatchId);
    const press = batch && getPress(batch, socket.data.participantId);
    callback?.(press?.rank || null);
  });

  // PARTICIPANT PRESSES BUZZER
  socket.on("pressBuzzer", callback => {
    const batch = getActiveBatch();

    if (!socket.data.participantId ||
        socket.data.participantBatchId !== batch?.id) {
      return callback?.({
        success: false,
        message: "Please register for the current batch."
      });
    }

    const round = batch.currentRound;

    if (!round || !round.active || Date.now() >= round.deadline) {
      if (round?.active) finishRound(batch);

      return callback?.({
        success: false,
        message: "Buzzer is closed."
      });
    }

    if (getPress(batch, socket.data.participantId)) {
      return callback?.({
        success: false,
        message: "Your press is already recorded."
      });
    }

    const participant = batch.participants.find(
      p => p.id === socket.data.participantId
    );

    if (!participant) {
      return callback?.({ success: false, message: "Participant not found." });
    }

    const press = {
      participantId: participant.id,
      name: participant.name,
      college: participant.college,
      rollNo: participant.rollNo,
      rank: round.presses.length + 1,
      time: new Date().toLocaleTimeString("en-IN")
    };

    round.presses.push(press);
    saveData();

    callback?.({ success: true, rank: press.rank });

    broadcastState();
    sendAllAdminData();
  });

  // ADMIN LOGIN
  socket.on("adminLogin", (details, callback) => {
    const email = String(details?.email || "").trim();
    const password = String(details?.password || "");

    if (email !== ADMIN_EMAIL || password !== ADMIN_PASSWORD) {
      return callback?.({
        success: false,
        message: "Invalid email or password."
      });
    }

    socket.data.isAdmin = true;
    socket.data.selectedBatchId = database.activeBatchId;

    callback?.({ success: true });
    sendAdminData(socket);
  });

  // ADMIN SELECTS A BATCH
  socket.on("adminSelectBatch", (batchId, callback) => {
    if (!socket.data.isAdmin) {
      return callback?.({ success: false, message: "Unauthorized." });
    }

    const batch = getBatch(batchId);

    if (!batch) {
      return callback?.({ success: false, message: "Batch not found." });
    }

    socket.data.selectedBatchId = batch.id;
    sendAdminData(socket);

    callback?.({ success: true });
  });

  // ADMIN STARTS A NEW BATCH
  socket.on("adminStartNewBatch", callback => {
    if (!socket.data.isAdmin) {
      return callback?.({ success: false, message: "Unauthorized." });
    }

    const oldBatch = getActiveBatch();

    if (oldBatch?.currentRound?.active) {
      oldBatch.currentRound.active = false;
      oldBatch.currentRound.finishedAt = new Date().toISOString();
    }

    const number = database.nextBatchNumber++;
    const batch = createBatch(number);

    database.batches.push(batch);
    database.activeBatchId = batch.id;

    if (roundTimer) {
      clearTimeout(roundTimer);
      roundTimer = null;
    }

    io.sockets.sockets.forEach(client => {
      if (!client.data.isAdmin) {
        client.data.participantId = null;
        client.data.participantBatchId = null;

        client.emit("newBatchStarted", {
          batchId: batch.id,
          batchName: batch.name
        });
      } else {
        client.data.selectedBatchId = batch.id;
      }
    });

    saveData();

    callback?.({
      success: true,
      batchId: batch.id,
      batchName: batch.name
    });

    broadcastState();
    sendAllAdminData();
  });

  // ADMIN ENABLES BUZZER FOR 30 SECONDS
  socket.on("adminEnableBuzzer", callback => {
    if (!socket.data.isAdmin) {
      return callback?.({ success: false, message: "Unauthorized." });
    }

    const batch = getActiveBatch();

    if (!batch || socket.data.selectedBatchId !== batch.id) {
      return callback?.({
        success: false,
        message: "Select the active batch to start a question."
      });
    }

    if (batch.currentRound?.active &&
        batch.currentRound.deadline > Date.now()) {
      return callback?.({
        success: false,
        message: "The current buzzer round is still active."
      });
    }

    const round = {
      questionNumber: batch.questions.length + 1,
      active: true,
      startedAt: new Date().toISOString(),
      deadline: Date.now() + DURATION * 1000,
      presses: []
    };

    batch.questions.push(round);
    batch.currentRound = round;

    saveData();
    scheduleRoundTimer(batch);

    callback?.({
      success: true,
      questionNumber: round.questionNumber,
      duration: DURATION
    });

    broadcastState();
    sendAllAdminData();
  });

  // ADMIN REFRESHES DATA
  socket.on("adminGetData", () => {
    sendAdminData(socket);
  });

  // CSV EXPORT
  socket.on("adminDownloadCSV", callback => {
    if (!socket.data.isAdmin) {
      return callback?.({ success: false, message: "Unauthorized." });
    }

    const batch = getBatch(socket.data.selectedBatchId);

    if (!batch) {
      return callback?.({ success: false, message: "Batch not found." });
    }

    const rows = [
      ["Batch", "Question", "Rank", "Name", "College", "Roll Number", "Press Time"]
    ];

    batch.questions.forEach(question => {
      question.presses.forEach(press => {
        rows.push([
          batch.name,
          question.questionNumber,
          press.rank,
          press.name,
          press.college,
          press.rollNo,
          press.time
        ]);
      });
    });

    const csv = rows.map(row => row.map(csvEscape).join(",")).join("\n");

    callback?.({
      success: true,
      filename: `${batch.name.replace(/\s+/g, "_")}_Report.csv`,
      csv
    });
  });

  // ADMIN LOGOUT
  socket.on("adminLogout", callback => {
    socket.data.isAdmin = false;
    socket.data.selectedBatchId = null;
    callback?.({ success: true });
  });

  socket.on("disconnect", () => {
    console.log("Disconnected:", socket.id);
  });
});

// Restore active timer after server restart
const savedBatch = getActiveBatch();
if (savedBatch?.currentRound?.active) {
  if (savedBatch.currentRound.deadline > Date.now()) {
    scheduleRoundTimer(savedBatch);
  } else {
    savedBatch.currentRound.active = false;
    saveData();
  }
}

server.listen(PORT, () => {
  console.log(`BuzzerX running on port ${PORT}`);
  console.log(`Admin email: ${ADMIN_EMAIL}`);
});
