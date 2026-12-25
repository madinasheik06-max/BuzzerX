
const socket = io();

const $ = id => document.getElementById(id);

let registered = false;
let currentBatchId = null;
let endTime = null;
let adminLoggedIn = false;

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function showMessage(id, message, success = false) {
  const element = $(id);
  if (!element) return;
  element.textContent = message;
  element.style.color = success ? "#16a36a" : "#dc3545";
}

function showParticipantPage() {
  $("participantPage").classList.remove("hidden");
  $("adminLoginPage").classList.remove("hidden");
  $("adminDashboard").classList.add("hidden");
}

function showAdminDashboard() {
  $("participantPage").classList.add("hidden");
  $("adminLoginPage").classList.add("hidden");
  $("adminDashboard").classList.remove("hidden");
}

function setRegistered(participant, batchName) {
  registered = true;

  $("registrationForm").classList.add("hidden");
  $("registeredInfo").classList.remove("hidden");

  $("welcomeName").textContent = participant.name;
  $("participantBatch").textContent = batchName || "Current Batch";

  localStorage.setItem("buzzerxRollNo", participant.rollNo);
  localStorage.setItem("buzzerxBatchId", currentBatchId || "");
}

function clearRegistration(message = "") {
  registered = false;

  $("registrationForm").classList.remove("hidden");
  $("registeredInfo").classList.add("hidden");

  $("playerName").value = "";
  $("collegeName").value = "";
  $("rollNumber").value = "";

  $("buzzerBtn").disabled = true;
  $("timer").textContent = "00";
  $("myRank").textContent = "";
  $("gameMessage").textContent = message;

  localStorage.removeItem("buzzerxRollNo");
  localStorage.removeItem("buzzerxBatchId");
}

function updateTimer() {
  if (!endTime) return;

  const remaining = Math.max(
    0,
    Math.ceil((endTime - Date.now()) / 1000)
  );

  $("timer").textContent = String(remaining).padStart(2, "0");

  if (remaining <= 0) {
    $("buzzerBtn").disabled = true;
    $("gameMessage").textContent =
      "Time is up! Waiting for the next question.";
    endTime = null;
  }
}

function applyGameState(state) {
  if (!state) return;

  if (state.batchId) currentBatchId = state.batchId;

  if (state.active && state.deadline) {
    endTime = state.deadline;
    $("buzzerBtn").disabled = !registered || state.alreadyPressed;

    $("gameMessage").textContent = state.alreadyPressed
      ? "Your response has been recorded!"
      : "Buzzer is LIVE! Press now.";
  } else {
    endTime = null;
    $("timer").textContent = "00";
    $("buzzerBtn").disabled = true;
    $("gameMessage").textContent =
      "Waiting for admin to enable the buzzer.";
  }

  $("questionNumber").textContent = state.questionNumber
    ? "Question " + state.questionNumber
    : "Waiting for Admin";

  if (state.myRank) {
    $("myRank").textContent = "Your Rank: " + state.myRank;
  }
}

function resumeRegistration() {
  const rollNo = localStorage.getItem("buzzerxRollNo");
  const batchId = localStorage.getItem("buzzerxBatchId");

  if (!rollNo || !batchId) return;

  socket.emit("resumeRegistration", { rollNo, batchId }, result => {
    if (result && result.success) {
      currentBatchId = result.batchId;
      setRegistered(result.participant, result.batchName);

      socket.emit("getMyRank", rank => {
        if (rank) $("myRank").textContent = "Your Rank: " + rank;
      });
    } else {
      clearRegistration("Please register for the current batch.");
    }
  });
}

// CONNECTION
socket.on("connect", () => {
  $("connectionStatus").textContent = "Connected";
  $("connectionStatus").style.color = "#16a36a";

  resumeRegistration();
  socket.emit("gameState");
});

socket.on("disconnect", () => {
  $("connectionStatus").textContent = "Reconnecting...";
  $("connectionStatus").style.color = "#dc3545";
});

socket.on("connect_error", () => {
  $("connectionStatus").textContent = "Connection Error";
  $("connectionStatus").style.color = "#dc3545";
});

socket.on("gameState", applyGameState);

socket.on("newBatchStarted", data => {
  currentBatchId = data.batchId;
  clearRegistration(
    "A new batch has started. Please register again."
  );
  showParticipantPage();
});

// PARTICIPANT REGISTRATION
$("registerBtn").addEventListener("click", () => {
  const name = $("playerName").value.trim();
  const college = $("collegeName").value.trim();
  const rollNo = $("rollNumber").value.trim();

  if (!name || !college || !rollNo) {
    showMessage("registrationMessage", "Please fill all details.");
    return;
  }

  $("registerBtn").disabled = true;

  socket.emit("register", { name, college, rollNo }, result => {
    $("registerBtn").disabled = false;

    if (!result || !result.success) {
      showMessage(
        "registrationMessage",
        result?.message || "Registration failed."
      );
      return;
    }

    currentBatchId = result.batchId;
    setRegistered(result.participant, result.batchName);

    showMessage(
      "registrationMessage",
      "Registration successful!",
      true
    );

    socket.emit("gameState");
  });
});

// PARTICIPANT BUZZER
$("buzzerBtn").addEventListener("click", () => {
  if (!registered) return;

  $("buzzerBtn").disabled = true;

  socket.emit("pressBuzzer", result => {
    if (!result || !result.success) {
      showMessage(
        "gameMessage",
        result?.message || "Unable to record your press."
      );
      socket.emit("gameState");
      return;
    }

    $("myRank").textContent = "Your Rank: " + result.rank;
    $("gameMessage").textContent =
      "Your buzzer press has been recorded!";
  });
});

// ADMIN LOGIN
$("adminLoginBtn").addEventListener("click", () => {
  const email = $("adminEmail").value.trim();
  const password = $("adminPassword").value;

  if (!email || !password) {
    showMessage("adminMessage", "Enter email and password.");
    return;
  }

  $("adminLoginBtn").disabled = true;

  socket.emit("adminLogin", { email, password }, result => {
    $("adminLoginBtn").disabled = false;

    if (!result || !result.success) {
      showMessage(
        "adminMessage",
        result?.message || "Invalid login details."
      );
      return;
    }

    adminLoggedIn = true;
    showAdminDashboard();
    socket.emit("adminGetData");
  });
});

// ADMIN BATCH SELECTION
$("batchSelector").addEventListener("change", () => {
  if (!adminLoggedIn) return;

  socket.emit("adminSelectBatch", $("batchSelector").value);
});

// START NEW BATCH
$("newBatchBtn").addEventListener("click", () => {
  if (!adminLoggedIn) return;

  const confirmed = confirm(
    "Start a new batch? Previous batch data will be preserved."
  );

  if (!confirmed) return;

  socket.emit("adminStartNewBatch", result => {
    if (!result || !result.success) {
      alert(result?.message || "Unable to start new batch.");
      return;
    }

    socket.emit("adminGetData");
  });
});

// ENABLE BUZZER
$("enableBtn").addEventListener("click", () => {
  if (!adminLoggedIn) return;

  $("enableBtn").disabled = true;

  socket.emit("adminEnableBuzzer", result => {
    $("enableBtn").disabled = false;

    if (!result || !result.success) {
      alert(result?.message || "Unable to enable buzzer.");
      return;
    }

    socket.emit("adminGetData");
  });
});

// ADMIN LOGOUT
$("logoutBtn").addEventListener("click", () => {
  socket.emit("adminLogout");
  adminLoggedIn = false;
  showParticipantPage();
});

// ADMIN DASHBOARD LIVE DATA
socket.on("adminData", data => {
  if (!data || !adminLoggedIn) return;

  const participants = data.participants || [];
  const questions = data.questions || [];
  const round = data.currentRound;

  $("registeredCount").textContent = participants.length;
  $("pressedCount").textContent = round?.presses?.length || 0;
  $("adminQuestion").textContent = round?.questionNumber || 0;
  $("currentBatchLabel").textContent = data.batchName || "Batch 1";

  const selector = $("batchSelector");
  selector.innerHTML = "";

  (data.batches || []).forEach(batch => {
    const option = document.createElement("option");
    option.value = batch.id;
    option.textContent = batch.name;
    selector.appendChild(option);
  });

  selector.value = data.batchId || "";

  $("participantsTable").innerHTML = participants.map((p, index) => `
    <tr>
      <td>${index + 1}</td>
      <td>${escapeHTML(p.name)}</td>
      <td>${escapeHTML(p.college)}</td>
      <td>${escapeHTML(p.rollNo)}</td>
    </tr>
  `).join("") || '<tr><td colspan="4">No participants registered.</td></tr>';

  const presses = round?.presses || [];

  $("pressesTable").innerHTML = presses.map(p => `
    <tr>
      <td><strong>#${p.rank}</strong></td>
      <td>${escapeHTML(p.name)}</td>
      <td>${escapeHTML(p.college)}</td>
      <td>${escapeHTML(p.rollNo)}</td>
      <td>${escapeHTML(p.time || "")}</td>
    </tr>
  `).join("") || '<tr><td colspan="5">No buzzer presses yet.</td></tr>';

  $("historyList").innerHTML = questions.map(q => `
    <div>
      <strong>Question ${q.questionNumber}</strong>
      — ${(q.presses || []).length} participants pressed
      ${q.active ? "(Active)" : "(Closed)"}
    </div>
  `).join("") || "No question history yet.";
});

// CSV DOWNLOAD
$("downloadBtn").addEventListener("click", () => {
  if (!adminLoggedIn) return;

  socket.emit("adminDownloadCSV", result => {
    if (!result || !result.success) {
      alert(result?.message || "CSV download failed.");
      return;
    }

    const blob = new Blob([result.csv], {
      type: "text/csv;charset=utf-8;"
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = result.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();

    URL.revokeObjectURL(url);
  });
});

setInterval(updateTimer, 200);
