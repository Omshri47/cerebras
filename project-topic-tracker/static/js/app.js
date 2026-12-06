(() => {
  "use strict";

  const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content || "";
  const page = document.body.dataset.page;
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);

  async function api(url, options = {}) {
    const headers = { Accept: "application/json", ...(options.headers || {}) };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["X-CSRF-Token"] = csrfToken;
    } else if (!["GET", "HEAD"].includes((options.method || "GET").toUpperCase())) {
      headers["X-CSRF-Token"] = csrfToken;
    }
    const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Something went wrong. Please try again.");
    return result;
  }

  function toast(message, kind = "success") {
    const region = document.querySelector("#toast-region");
    if (!region) return;
    const item = document.createElement("div");
    item.className = `toast toast-${kind}`;
    item.textContent = message;
    region.append(item);
    window.setTimeout(() => item.remove(), 3600);
  }

  const statusLabels = {
    not_started: "Not started", in_progress: "In progress", completed: "Completed", on_hold: "On hold",
  };

  function prettyDate(value) {
    if (!value) return "No target date";
    const date = new Date(`${value}T00:00:00`);
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date);
  }

  async function loadOverview() {
    const data = await api("/api/overview");
    document.querySelectorAll("[data-stat]").forEach((node) => {
      node.textContent = data[node.dataset.stat] ?? 0;
    });
  }

  function renderTask(task) {
    return `<div class="task-row ${task.is_done ? "task-is-done" : ""}" data-task-row="${task.id}">
      <label class="task-toggle"><input type="checkbox" data-action="toggle-task" data-task-id="${task.id}" ${task.is_done ? "checked" : ""} aria-label="Mark ${escapeHtml(task.title)} ${task.is_done ? "not done" : "done"}"><span class="custom-check">✓</span></label>
      <div class="task-copy"><span class="task-title">${escapeHtml(task.title)}</span>${task.description ? `<small>${escapeHtml(task.description)}</small>` : ""}${task.blocker ? `<span class="blocker-note"><span>!</span>${escapeHtml(task.blocker)}</span>` : ""}</div>
      <div class="task-actions"><button type="button" class="mini-icon" data-action="edit-task" data-task-id="${task.id}" aria-label="Edit task">✎</button><button type="button" class="mini-icon danger-hover" data-action="delete-task" data-task-id="${task.id}" aria-label="Delete task">×</button></div>
    </div>`;
  }

  function renderTopic(topic) {
    const due = topic.due_date ? prettyDate(topic.due_date) : "Add a target date";
    const overdue = topic.due_date && topic.due_date < new Date().toISOString().slice(0, 10) && topic.status !== "completed";
    return `<article class="topic-card" data-topic-card="${topic.id}" data-status="${topic.status}" data-search="${escapeHtml(`${topic.title} ${topic.description}`.toLowerCase())}">
      <div class="topic-card-head"><div class="topic-heading-copy"><div class="topic-tags"><span class="status-pill status-${topic.status}"><span class="status-dot"></span>${statusLabels[topic.status]}</span><span class="priority-tag priority-${topic.priority}">${topic.priority} priority</span></div><h3>${escapeHtml(topic.title)}</h3></div>
      <button class="mini-icon topic-edit" type="button" data-action="edit-topic" data-topic-id="${topic.id}" aria-label="Edit ${escapeHtml(topic.title)}">···</button></div>
      ${topic.description ? `<p class="topic-description">${escapeHtml(topic.description)}</p>` : ""}
      <div class="topic-progress-line"><span>Progress</span><b>${topic.progress}%</b></div><div class="progress-track topic-progress"><span style="width:${topic.progress}%"></span></div>
      <div class="topic-meta"><span class="meta-date ${overdue ? "meta-overdue" : ""}"><span>◷</span>${escapeHtml(due)}${overdue ? " · overdue" : ""}</span><span>${topic.completed_tasks} / ${topic.task_count} tasks</span></div>
      <div class="topic-task-list">${topic.tasks.length ? topic.tasks.map(renderTask).join("") : `<div class="no-tasks">No tasks yet. Add one small next step.</div>`}</div>
      <div class="suggestion-list" data-suggestions="${topic.id}"></div>
      <div class="topic-card-footer"><button type="button" class="subtle-action" data-action="add-task" data-topic-id="${topic.id}"><span>＋</span> Add task</button><button type="button" class="subtle-action ai-action" data-action="suggest" data-topic-id="${topic.id}"><span>✦</span> Suggest steps</button><button type="button" class="subtle-action delete-topic-action" data-action="delete-topic" data-topic-id="${topic.id}">Delete</button></div>
    </article>`;
  }

  let topicsCache = [];
  function applyTopicFilters() {
    const query = document.querySelector("#topic-search")?.value.trim().toLowerCase() || "";
    const status = document.querySelector("#topic-filter")?.value || "all";
    let visible = 0;
    document.querySelectorAll("[data-topic-card]").forEach((card) => {
      const show = (!query || card.dataset.search.includes(query)) && (status === "all" || card.dataset.status === status);
      card.hidden = !show;
      visible += Number(show);
    });
    const empty = document.querySelector(".empty-filter-state");
    if (empty) empty.hidden = visible > 0 || !topicsCache.length;
  }

  async function loadTopics() {
    const list = document.querySelector("#topic-list");
    try {
      const data = await api("/api/topics");
      topicsCache = data.topics;
      if (!topicsCache.length) {
        list.innerHTML = `<div class="empty-state"><div class="empty-illustration">✳</div><h3>Your first topic starts here.</h3><p>Choose one project or area of focus. You can always break it down into smaller steps later.</p><button type="button" class="button" data-action="new-topic">Create your first topic <span>→</span></button></div>`;
      } else {
        list.innerHTML = topicsCache.map(renderTopic).join("") + `<div class="empty-filter-state" hidden><h3>No topics match that view.</h3><p>Try a different search or status.</p></div>`;
      }
      applyTopicFilters();
      await loadOverview();
    } catch (error) {
      list.innerHTML = `<div class="error-state">${escapeHtml(error.message)}</div>`;
    }
  }

  const topicModal = document.querySelector("#topic-modal");
  const taskModal = document.querySelector("#task-modal");
  function openTopicModal(topic = null) {
    document.querySelector("#topic-modal-title").textContent = topic ? "Edit topic" : "Create a topic";
    document.querySelector("#topic-id").value = topic?.id || "";
    document.querySelector("#topic-title").value = topic?.title || "";
    document.querySelector("#topic-description").value = topic?.description || "";
    document.querySelector("#topic-status").value = topic?.status || "not_started";
    document.querySelector("#topic-priority").value = topic?.priority || "medium";
    document.querySelector("#topic-due-date").value = topic?.due_date || "";
    topicModal.showModal();
    window.setTimeout(() => document.querySelector("#topic-title").focus(), 50);
  }

  function openTaskModal(topicId, task = null) {
    document.querySelector("#task-modal-title").textContent = task ? "Edit task" : "Add a task";
    document.querySelector("#task-topic-id").value = topicId;
    document.querySelector("#task-id").value = task?.id || "";
    document.querySelector("#task-title").value = task?.title || "";
    document.querySelector("#task-description").value = task?.description || "";
    document.querySelector("#task-blocker").value = task?.blocker || "";
    taskModal.showModal();
    window.setTimeout(() => document.querySelector("#task-title").focus(), 50);
  }

  function closeDialog(dialog) { if (dialog?.open) dialog.close(); }

  async function onTopicListClick(event) {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    const topicId = Number(button.dataset.topicId);
    const taskId = Number(button.dataset.taskId);
    const topic = topicsCache.find((item) => item.id === topicId);
    const task = topic?.tasks.find((item) => item.id === taskId);
    try {
      if (action === "new-topic") openTopicModal();
      if (action === "edit-topic" && topic) openTopicModal(topic);
      if (action === "add-task") openTaskModal(topicId);
      if (action === "edit-task" && topic && task) openTaskModal(topicId, task);
      if (action === "delete-topic" && topic && window.confirm(`Delete “${topic.title}” and all its tasks?`)) {
        await api(`/api/topics/${topicId}`, { method: "DELETE" });
        toast("Topic deleted."); await loadTopics();
      }
      if (action === "delete-task" && task && window.confirm(`Delete “${task.title}”?`)) {
        await api(`/api/tasks/${taskId}`, { method: "DELETE" });
        toast("Task deleted."); await loadTopics();
      }
      if (action === "suggest") await suggestForTopic(topic, button);
      if (action === "add-suggestion") {
        const suggestion = button.dataset.title;
        await api(`/api/topics/${topicId}/tasks`, { method: "POST", body: JSON.stringify({ title: suggestion }) });
        toast("Suggested step added."); await loadTopics();
      }
    } catch (error) { toast(error.message, "error"); }
  }

  async function suggestForTopic(topic, button) {
    if (!topic) return;
    button.disabled = true;
    const original = button.innerHTML;
    button.innerHTML = "✦ Thinking…";
    try {
      const result = await api(`/api/topics/${topic.id}/suggest-tasks`, { method: "POST", body: JSON.stringify({}) });
      const holder = document.querySelector(`[data-suggestions="${topic.id}"]`);
      holder.innerHTML = result.suggestions.length ? `<div class="suggestion-head"><span>AI suggestions</span><button type="button" class="mini-icon" data-action="dismiss-suggestions" data-topic-id="${topic.id}" aria-label="Dismiss suggestions">×</button></div>${result.suggestions.map((title) => `<div class="suggestion-row"><span>${escapeHtml(title)}</span><button type="button" data-action="add-suggestion" data-topic-id="${topic.id}" data-title="${escapeHtml(title)}">＋ Add</button></div>`).join("")}` : `<p class="no-suggestions">No suggestions came back. Try again.</p>`;
    } catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; button.innerHTML = original; }
  }

  function bindDashboard() {
    document.querySelector("#add-topic-btn")?.addEventListener("click", () => openTopicModal());
    document.querySelector("#topic-list")?.addEventListener("click", (event) => {
      if (event.target.closest('[data-action="dismiss-suggestions"]')) {
        const id = event.target.closest('[data-action="dismiss-suggestions"]').dataset.topicId;
        document.querySelector(`[data-suggestions="${id}"]`).innerHTML = "";
        return;
      }
      onTopicListClick(event);
    });
    document.querySelector("#topic-list")?.addEventListener("change", async (event) => {
      const input = event.target.closest('[data-action="toggle-task"]');
      if (!input) return;
      try {
        await api(`/api/tasks/${input.dataset.taskId}`, { method: "PUT", body: JSON.stringify({ is_done: input.checked }) });
        await loadTopics();
      } catch (error) { input.checked = !input.checked; toast(error.message, "error"); }
    });
    document.querySelector("#topic-search")?.addEventListener("input", applyTopicFilters);
    document.querySelector("#topic-filter")?.addEventListener("change", applyTopicFilters);
    document.querySelectorAll("[data-close-modal]").forEach((button) => button.addEventListener("click", () => {
      closeDialog(button.closest("dialog"));
    }));
    topicModal?.addEventListener("click", (event) => { if (event.target === topicModal) closeDialog(topicModal); });
    taskModal?.addEventListener("click", (event) => { if (event.target === taskModal) closeDialog(taskModal); });
    document.querySelector("#topic-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const id = document.querySelector("#topic-id").value;
      const payload = {
        title: document.querySelector("#topic-title").value,
        description: document.querySelector("#topic-description").value,
        status: document.querySelector("#topic-status").value,
        priority: document.querySelector("#topic-priority").value,
        due_date: document.querySelector("#topic-due-date").value,
      };
      try {
        await api(id ? `/api/topics/${id}` : "/api/topics", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
        closeDialog(topicModal); toast(id ? "Topic updated." : "Topic created."); await loadTopics();
      } catch (error) { toast(error.message, "error"); }
    });
    document.querySelector("#task-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const topicId = document.querySelector("#task-topic-id").value;
      const id = document.querySelector("#task-id").value;
      const payload = {
        title: document.querySelector("#task-title").value,
        description: document.querySelector("#task-description").value,
        blocker: document.querySelector("#task-blocker").value,
      };
      try {
        await api(id ? `/api/tasks/${id}` : `/api/topics/${topicId}/tasks`, { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
        closeDialog(taskModal); toast(id ? "Task updated." : "Task added."); await loadTopics();
      } catch (error) { toast(error.message, "error"); }
    });
    loadTopics();
  }

  function bindProfile() {
    const profileForm = document.querySelector("#profile-form");
    profileForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const message = document.querySelector("#profile-message");
      message.textContent = "Saving…"; message.className = "save-message";
      try {
        const result = await api("/api/profile", { method: "PUT", body: JSON.stringify({
          name: document.querySelector("#profile-name").value,
          email: document.querySelector("#profile-email").value,
        }) });
        message.textContent = "Saved"; message.classList.add("success-text");
        document.querySelector(".profile-sidebar h2").textContent = result.user.name;
        document.querySelector(".profile-sidebar > p").textContent = result.user.email;
        document.querySelector(".profile-avatar").textContent = result.user.name[0].toUpperCase();
        document.querySelector(".avatar-link").textContent = result.user.name[0].toUpperCase();
        toast("Profile updated.");
      } catch (error) { message.textContent = error.message; message.classList.add("error-text"); }
    });
    document.querySelector("#password-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const message = document.querySelector("#password-message");
      message.textContent = "Updating…"; message.className = "save-message";
      try {
        await api("/api/profile/password", { method: "PUT", body: JSON.stringify({
          current_password: document.querySelector("#current-password").value,
          new_password: document.querySelector("#new-password").value,
        }) });
        event.currentTarget.reset(); message.textContent = "Password updated"; message.classList.add("success-text"); toast("Password updated.");
      } catch (error) { message.textContent = error.message; message.classList.add("error-text"); }
    });
  }

  function bindAnalytics() {
    const legendLabels = ["In progress", "Not started", "On hold", "Completed"];
    const statusKeys = ["in_progress", "not_started", "on_hold", "completed"];
    const colors = ["#42685d", "#d7d5cb", "#d8a982", "#a8c5ae"];
    api("/api/analytics").then((data) => {
      const total = data.total_tasks;
      document.querySelector("#analytics-completed").textContent = data.completed_tasks;
      document.querySelector("#analytics-total").textContent = total;
      document.querySelector("#analytics-blockers").textContent = data.blockers;
      document.querySelector("#analytics-rate").textContent = total ? `${Math.round(data.completed_tasks * 100 / total)}%` : "0%";
      document.querySelector("#topic-total-center").textContent = data.topics.length;
      document.querySelector("#status-legend").innerHTML = statusKeys.map((key, index) => `<span><i style="--legend-color:${colors[index]}"></i>${legendLabels[index]} <b>${data.status_counts[key] || 0}</b></span>`).join("");
      const topicList = document.querySelector("#analytics-topic-list");
      if (!data.topics.length) {
        topicList.innerHTML = `<div class="empty-detail"><span>✳</span><div><b>Nothing to chart yet.</b><p>Create your first topic and your insights will show up here.</p></div><a href="/dashboard" class="inline-link">Add a topic →</a></div>`;
      } else {
        topicList.innerHTML = data.topics.map((topic) => `<div class="analytics-topic-row"><span class="analytics-topic-name">${escapeHtml(topic.title)}</span><span class="status-pill status-${topic.status}"><span class="status-dot"></span>${statusLabels[topic.status]}</span><div class="analytics-progress"><div class="progress-track"><span style="width:${topic.progress}%"></span></div><b>${topic.progress}%</b></div><span class="priority-tag priority-${topic.priority}">${topic.priority}</span></div>`).join("");
      }
      if (typeof Chart === "undefined") {
        document.querySelectorAll(".chart-wrap").forEach((chart) => chart.insertAdjacentHTML("beforeend", '<p class="chart-fallback">Charts could not load. Your topic details are listed below.</p>'));
        return;
      }
      new Chart(document.querySelector("#status-chart"), {
        type: "doughnut", data: { labels: legendLabels, datasets: [{ data: statusKeys.map((key) => data.status_counts[key] || 0), backgroundColor: colors, borderWidth: 0, hoverOffset: 5 }] },
        options: { cutout: "76%", maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { backgroundColor: "#1f302b", padding: 11, cornerRadius: 8 } } },
      });
      const compact = window.matchMedia("(max-width: 640px)").matches;
      new Chart(document.querySelector("#progress-chart"), {
        type: "bar", data: { labels: data.topics.map((topic) => topic.title), datasets: [{ data: data.topics.map((topic) => topic.progress), backgroundColor: "#a8c5ae", hoverBackgroundColor: "#42685d", borderRadius: 6, maxBarThickness: 38 }] },
        options: { indexAxis: compact ? "y" : "x", maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (context) => ` ${context.raw}% complete` }, backgroundColor: "#1f302b", padding: 11, cornerRadius: 8 } }, scales: { x: { beginAtZero: true, max: 100, grid: { color: "#eeeee8" }, ticks: { callback: (value) => `${value}%`, color: "#888e84", font: { family: "DM Sans" } }, border: { display: false } }, y: { grid: { display: false }, ticks: { color: "#59615a", font: { family: "DM Sans" }, autoSkip: false }, border: { display: false } } } },
      });
    }).catch((error) => {
      document.querySelector("#analytics-topic-list").innerHTML = `<div class="error-state">${escapeHtml(error.message)}</div>`;
    });
  }

  if (page === "dashboard") bindDashboard();
  if (page === "analytics") bindAnalytics();
  if (page === "profile") bindProfile();
})();
