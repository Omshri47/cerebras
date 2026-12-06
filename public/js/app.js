(() => {
  "use strict";

  const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content || "";
  const page = document.body.dataset.page;

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "className") {
        node.className = value;
      } else if (key === "text") {
        node.textContent = String(value);
      } else if (key === "dataset") {
        for (const [dKey, dVal] of Object.entries(value)) {
          node.dataset[dKey] = String(dVal);
        }
      } else if (key === "style") {
        for (const [sKey, sVal] of Object.entries(value)) {
          node.style.setProperty(sKey, String(sVal));
        }
      } else if (key === "checked") {
        node.checked = Boolean(value);
      } else if (key === "hidden") {
        node.hidden = Boolean(value);
      } else {
        node.setAttribute(key, String(value));
      }
    }
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      node.append(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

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
    const item = el("div", { className: `toast toast-${kind}`, text: message });
    region.append(item);
    window.setTimeout(() => item.remove(), 3600);
  }

  const statusLabels = {
    not_started: "Not started",
    in_progress: "In progress",
    completed: "Completed",
    on_hold: "On hold",
  };

  function prettyDate(value) {
    if (!value) return "No target date";
    const date = new Date(`${value}T00:00:00`);
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date);
  }

  async function loadOverview() {
    const data = await api("/api/overview");
    document.querySelectorAll("[data-stat]").forEach((node) => {
      node.textContent = String(data[node.dataset.stat] ?? 0);
    });
  }

  function renderTask(task) {
    const checkbox = el("input", {
      type: "checkbox",
      checked: task.is_done,
      dataset: { action: "toggle-task", taskId: task.id },
      "aria-label": `Mark ${task.title} ${task.is_done ? "not done" : "done"}`,
    });
    const toggle = el("label", { className: "task-toggle" }, [
      checkbox,
      el("span", { className: "custom-check", text: "✓" }),
    ]);

    const copyChildren = [el("span", { className: "task-title", text: task.title })];
    if (task.description) {
      copyChildren.push(el("small", { text: task.description }));
    }
    if (task.blocker) {
      copyChildren.push(
        el("span", { className: "blocker-note" }, [
          el("span", { text: "!" }),
          task.blocker,
        ]),
      );
    }

    const actions = el("div", { className: "task-actions" }, [
      el("button", {
        type: "button",
        className: "mini-icon",
        dataset: { action: "edit-task", taskId: task.id },
        "aria-label": "Edit task",
        text: "✎",
      }),
      el("button", {
        type: "button",
        className: "mini-icon danger-hover",
        dataset: { action: "delete-task", taskId: task.id },
        "aria-label": "Delete task",
        text: "×",
      }),
    ]);

    return el(
      "div",
      {
        className: `task-row ${task.is_done ? "task-is-done" : ""}`,
        dataset: { taskRow: task.id },
      },
      [toggle, el("div", { className: "task-copy" }, copyChildren), actions],
    );
  }

  function renderTopic(topic) {
    const due = topic.due_date ? prettyDate(topic.due_date) : "Add a target date";
    const overdue =
      Boolean(topic.due_date) &&
      topic.due_date < new Date().toISOString().slice(0, 10) &&
      topic.status !== "completed";

    const tags = el("div", { className: "topic-tags" }, [
      el("span", { className: `status-pill status-${topic.status}` }, [
        el("span", { className: "status-dot" }),
        statusLabels[topic.status] || topic.status,
      ]),
      el("span", {
        className: `priority-tag priority-${topic.priority}`,
        text: `${topic.priority} priority`,
      }),
    ]);

    const head = el("div", { className: "topic-card-head" }, [
      el("div", { className: "topic-heading-copy" }, [
        tags,
        el("h3", { text: topic.title }),
      ]),
      el("button", {
        className: "mini-icon topic-edit",
        type: "button",
        dataset: { action: "edit-topic", topicId: topic.id },
        "aria-label": `Edit ${topic.title}`,
        text: "···",
      }),
    ]);

    const taskList = el(
      "div",
      { className: "topic-task-list" },
      topic.tasks.length
        ? topic.tasks.map(renderTask)
        : [el("div", { className: "no-tasks", text: "No tasks yet. Add one small next step." })],
    );

    const footer = el("div", { className: "topic-card-footer" }, [
      el("button", { type: "button", className: "subtle-action", dataset: { action: "add-task", topicId: topic.id } }, [
        el("span", { text: "＋" }),
        " Add task",
      ]),
      el("button", { type: "button", className: "subtle-action ai-action", dataset: { action: "suggest", topicId: topic.id } }, [
        el("span", { text: "✦" }),
        " Suggest steps",
      ]),
      el("button", {
        type: "button",
        className: "subtle-action delete-topic-action",
        dataset: { action: "delete-topic", topicId: topic.id },
        text: "Delete",
      }),
    ]);

    const cardChildren = [head];
    if (topic.description) {
      cardChildren.push(el("p", { className: "topic-description", text: topic.description }));
    }

    cardChildren.push(
      el("div", { className: "topic-progress-line" }, [
        el("span", { text: "Progress" }),
        el("b", { text: `${topic.progress}%` }),
      ]),
      el("div", { className: "progress-track topic-progress" }, [
        el("span", { style: { width: `${topic.progress}%` } }),
      ]),
      el("div", { className: "topic-meta" }, [
        el("span", { className: `meta-date ${overdue ? "meta-overdue" : ""}` }, [
          el("span", { text: "◷" }),
          `${due}${overdue ? " · overdue" : ""}`,
        ]),
        el("span", { text: `${topic.completed_tasks} / ${topic.task_count} tasks` }),
      ]),
      taskList,
      el("div", { className: "suggestion-list", dataset: { suggestions: topic.id } }),
      footer,
    );

    return el(
      "article",
      {
        className: "topic-card",
        dataset: {
          topicCard: topic.id,
          status: topic.status,
          search: `${topic.title} ${topic.description}`.toLowerCase(),
        },
      },
      cardChildren,
    );
  }

  let topicsCache = [];
  function applyTopicFilters() {
    const query = document.querySelector("#topic-search")?.value.trim().toLowerCase() || "";
    const status = document.querySelector("#topic-filter")?.value || "all";
    let visible = 0;
    document.querySelectorAll("[data-topic-card]").forEach((card) => {
      const show =
        (!query || (card.dataset.search || "").includes(query)) &&
        (status === "all" || card.dataset.status === status);
      card.hidden = !show;
      visible += Number(show);
    });
    const empty = document.querySelector(".empty-filter-state");
    if (empty) empty.hidden = visible > 0 || !topicsCache.length;
  }

  async function loadTopics() {
    const list = document.querySelector("#topic-list");
    if (!list) return;
    try {
      const data = await api("/api/topics");
      topicsCache = data.topics;
      if (!topicsCache.length) {
        const emptyState = el("div", { className: "empty-state" }, [
          el("div", { className: "empty-illustration", text: "✳" }),
          el("h3", { text: "Your first topic starts here." }),
          el("p", {
            text: "Choose one project or area of focus. You can always break it down into smaller steps later.",
          }),
          el("button", { type: "button", className: "button", dataset: { action: "new-topic" } }, [
            "Create your first topic ",
            el("span", { text: "→" }),
          ]),
        ]);
        list.replaceChildren(emptyState);
      } else {
        const emptyFilter = el("div", { className: "empty-filter-state", hidden: true }, [
          el("h3", { text: "No topics match that view." }),
          el("p", { text: "Try a different search or status." }),
        ]);
        list.replaceChildren(...topicsCache.map(renderTopic), emptyFilter);
      }
      applyTopicFilters();
      await loadOverview();
    } catch (error) {
      list.replaceChildren(el("div", { className: "error-state", text: error.message }));
    }
  }

  const topicModal = document.querySelector("#topic-modal");
  const taskModal = document.querySelector("#task-modal");
  const confirmModal = document.querySelector("#confirm-modal");

  function openConfirmDialog(title, message) {
    return new Promise((resolve) => {
      if (!confirmModal) {
        resolve(true);
        return;
      }
      const titleEl = document.querySelector("#confirm-modal-title");
      const msgEl = document.querySelector("#confirm-modal-message");
      const okBtn = document.querySelector("#confirm-modal-ok");
      if (titleEl) titleEl.textContent = title;
      if (msgEl) msgEl.textContent = message;

      let settled = false;
      const cleanup = (result) => {
        if (settled) return;
        settled = true;
        okBtn?.removeEventListener("click", onConfirm);
        confirmModal.removeEventListener("close", onClose);
        if (confirmModal.open) confirmModal.close();
        resolve(result);
      };
      const onConfirm = () => cleanup(true);
      const onClose = () => cleanup(false);

      okBtn?.addEventListener("click", onConfirm);
      confirmModal.addEventListener("close", onClose);
      confirmModal.showModal();
    });
  }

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

  function closeDialog(dialog) {
    if (dialog?.open) dialog.close();
  }

  async function onTopicListClick(event) {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    const topicId = Number(button.dataset.topicId);
    const taskId = Number(button.dataset.taskId);
    const topic = topicsCache.find((item) => item.id === topicId);
    const task =
      topic?.tasks.find((item) => item.id === taskId) ||
      topicsCache.flatMap((item) => item.tasks).find((item) => item.id === taskId);
    try {
      if (action === "new-topic") openTopicModal();
      if (action === "edit-topic" && topic) openTopicModal(topic);
      if (action === "add-task") openTaskModal(topicId);
      if (action === "edit-task" && task) openTaskModal(task.topic_id, task);
      if (action === "delete-topic" && topic) {
        const confirmed = await openConfirmDialog(
          "Delete topic",
          `Delete “${topic.title}” and all its tasks?`,
        );
        if (confirmed) {
          await api(`/api/topics/${topicId}`, { method: "DELETE" });
          toast("Topic deleted.");
          await loadTopics();
        }
      }
      if (action === "delete-task" && task) {
        const confirmed = await openConfirmDialog("Delete task", `Delete “${task.title}”?`);
        if (confirmed) {
          await api(`/api/tasks/${taskId}`, { method: "DELETE" });
          toast("Task deleted.");
          await loadTopics();
        }
      }
      if (action === "suggest") await suggestForTopic(topic, button);
      if (action === "add-suggestion") {
        const suggestion = button.dataset.title;
        await api(`/api/topics/${topicId}/tasks`, {
          method: "POST",
          body: JSON.stringify({ title: suggestion }),
        });
        toast("Suggested step added.");
        await loadTopics();
      }
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function suggestForTopic(topic, button) {
    if (!topic) return;
    button.disabled = true;
    const originalChildren = Array.from(button.childNodes);
    button.replaceChildren(document.createTextNode("✦ Thinking…"));
    try {
      const result = await api(`/api/topics/${topic.id}/suggest-tasks`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const holder = document.querySelector(`[data-suggestions="${topic.id}"]`);
      if (!holder) return;
      if (result.suggestions.length) {
        const header = el("div", { className: "suggestion-head" }, [
          el("span", { text: "AI suggestions" }),
          el("button", {
            type: "button",
            className: "mini-icon",
            dataset: { action: "dismiss-suggestions", topicId: topic.id },
            "aria-label": "Dismiss suggestions",
            text: "×",
          }),
        ]);
        const rows = result.suggestions.map((title) =>
          el("div", { className: "suggestion-row" }, [
            el("span", { text: title }),
            el("button", {
              type: "button",
              dataset: { action: "add-suggestion", topicId: topic.id, title },
              text: "＋ Add",
            }),
          ]),
        );
        holder.replaceChildren(header, ...rows);
      } else {
        holder.replaceChildren(
          el("p", { className: "no-suggestions", text: "No suggestions came back. Try again." }),
        );
      }
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
      button.replaceChildren(...originalChildren);
    }
  }

  function bindDashboard() {
    document.querySelector("#add-topic-btn")?.addEventListener("click", () => openTopicModal());
    document.querySelector("#topic-list")?.addEventListener("click", (event) => {
      const dismissBtn = event.target.closest('[data-action="dismiss-suggestions"]');
      if (dismissBtn) {
        const id = dismissBtn.dataset.topicId;
        document.querySelector(`[data-suggestions="${id}"]`)?.replaceChildren();
        return;
      }
      onTopicListClick(event);
    });
    document.querySelector("#topic-list")?.addEventListener("change", async (event) => {
      const input = event.target.closest('[data-action="toggle-task"]');
      if (!input) return;
      try {
        await api(`/api/tasks/${input.dataset.taskId}`, {
          method: "PUT",
          body: JSON.stringify({ is_done: input.checked }),
        });
        await loadTopics();
      } catch (error) {
        input.checked = !input.checked;
        toast(error.message, "error");
      }
    });
    document.querySelector("#topic-search")?.addEventListener("input", applyTopicFilters);
    document.querySelector("#topic-filter")?.addEventListener("change", applyTopicFilters);
    document.querySelectorAll("[data-close-modal]").forEach((button) =>
      button.addEventListener("click", () => {
        closeDialog(button.closest("dialog"));
      }),
    );
    topicModal?.addEventListener("click", (event) => {
      if (event.target === topicModal) closeDialog(topicModal);
    });
    taskModal?.addEventListener("click", (event) => {
      if (event.target === taskModal) closeDialog(taskModal);
    });
    confirmModal?.addEventListener("click", (event) => {
      if (event.target === confirmModal) closeDialog(confirmModal);
    });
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
        await api(id ? `/api/topics/${id}` : "/api/topics", {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(payload),
        });
        closeDialog(topicModal);
        toast(id ? "Topic updated." : "Topic created.");
        await loadTopics();
      } catch (error) {
        toast(error.message, "error");
      }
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
        await api(id ? `/api/tasks/${id}` : `/api/topics/${topicId}/tasks`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(payload),
        });
        closeDialog(taskModal);
        toast(id ? "Task updated." : "Task added.");
        await loadTopics();
      } catch (error) {
        toast(error.message, "error");
      }
    });
    loadTopics();
  }

  function bindProfile() {
    const profileForm = document.querySelector("#profile-form");
    profileForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const message = document.querySelector("#profile-message");
      message.textContent = "Saving…";
      message.className = "save-message";
      try {
        const result = await api("/api/profile", {
          method: "PUT",
          body: JSON.stringify({
            name: document.querySelector("#profile-name").value,
            email: document.querySelector("#profile-email").value,
          }),
        });
        message.textContent = "Saved";
        message.classList.add("success-text");
        document.querySelector(".profile-sidebar h2").textContent = result.user.name;
        document.querySelector(".profile-sidebar > p").textContent = result.user.email;
        document.querySelector(".profile-avatar").textContent = result.user.name[0].toUpperCase();
        document.querySelector(".avatar-link").textContent = result.user.name[0].toUpperCase();
        toast("Profile updated.");
      } catch (error) {
        message.textContent = error.message;
        message.classList.add("error-text");
      }
    });
    document.querySelector("#password-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const message = document.querySelector("#password-message");
      message.textContent = "Updating…";
      message.className = "save-message";
      try {
        await api("/api/profile/password", {
          method: "PUT",
          body: JSON.stringify({
            current_password: document.querySelector("#current-password").value,
            new_password: document.querySelector("#new-password").value,
          }),
        });
        event.currentTarget.reset();
        message.textContent = "Password updated";
        message.classList.add("success-text");
        toast("Password updated.");
      } catch (error) {
        message.textContent = error.message;
        message.classList.add("error-text");
      }
    });
  }

  function bindAnalytics() {
    const legendLabels = ["In progress", "Not started", "On hold", "Completed"];
    const statusKeys = ["in_progress", "not_started", "on_hold", "completed"];
    const colors = ["#42685d", "#d7d5cb", "#d8a982", "#a8c5ae"];
    api("/api/analytics")
      .then((data) => {
        const total = data.total_tasks;
        document.querySelector("#analytics-completed").textContent = String(data.completed_tasks);
        document.querySelector("#analytics-total").textContent = String(total);
        document.querySelector("#analytics-blockers").textContent = String(data.blockers);
        document.querySelector("#analytics-rate").textContent = total
          ? `${Math.round((data.completed_tasks * 100) / total)}%`
          : "0%";
        document.querySelector("#topic-total-center").textContent = String(data.topics.length);

        const legendEl = document.querySelector("#status-legend");
        legendEl?.replaceChildren(
          ...statusKeys.map((key, index) =>
            el("span", {}, [
              el("i", { style: { "--legend-color": colors[index] } }),
              `${legendLabels[index]} `,
              el("b", { text: data.status_counts[key] || 0 }),
            ]),
          ),
        );

        const topicList = document.querySelector("#analytics-topic-list");
        if (!data.topics.length) {
          topicList?.replaceChildren(
            el("div", { className: "empty-detail" }, [
              el("span", { text: "✳" }),
              el("div", {}, [
                el("b", { text: "Nothing to chart yet." }),
                el("p", { text: "Create your first topic and your insights will show up here." }),
              ]),
              el("a", { href: "/dashboard", className: "inline-link", text: "Add a topic →" }),
            ]),
          );
        } else {
          topicList?.replaceChildren(
            ...data.topics.map((topic) =>
              el("div", { className: "analytics-topic-row" }, [
                el("span", { className: "analytics-topic-name", text: topic.title }),
                el("span", { className: `status-pill status-${topic.status}` }, [
                  el("span", { className: "status-dot" }),
                  statusLabels[topic.status] || topic.status,
                ]),
                el("div", { className: "analytics-progress" }, [
                  el("div", { className: "progress-track" }, [
                    el("span", { style: { width: `${topic.progress}%` } }),
                  ]),
                  el("b", { text: `${topic.progress}%` }),
                ]),
                el("span", {
                  className: `priority-tag priority-${topic.priority}`,
                  text: topic.priority,
                }),
              ]),
            ),
          );
        }

        if (typeof Chart === "undefined") {
          document.querySelectorAll(".chart-wrap").forEach((chart) => {
            chart.append(
              el("p", {
                className: "chart-fallback",
                text: "Charts could not load. Your topic details are listed below.",
              }),
            );
          });
          return;
        }

        new Chart(document.querySelector("#status-chart"), {
          type: "doughnut",
          data: {
            labels: legendLabels,
            datasets: [
              {
                data: statusKeys.map((key) => data.status_counts[key] || 0),
                backgroundColor: colors,
                borderWidth: 0,
                hoverOffset: 5,
              },
            ],
          },
          options: {
            cutout: "76%",
            maintainAspectRatio: false,
            plugins: {
              legend: { display: false },
              tooltip: { backgroundColor: "#1f302b", padding: 11, cornerRadius: 8 },
            },
          },
        });

        const compact = window.matchMedia("(max-width: 640px)").matches;
        const valueScale = {
          beginAtZero: true,
          max: 100,
          grid: { color: "#eeeee8" },
          ticks: {
            callback: (value) => `${value}%`,
            color: "#888e84",
            font: { family: "DM Sans" },
          },
          border: { display: false },
        };
        const categoryScale = {
          grid: { display: false },
          ticks: {
            color: "#59615a",
            font: { family: "DM Sans" },
            autoSkip: false,
          },
          border: { display: false },
        };

        new Chart(document.querySelector("#progress-chart"), {
          type: "bar",
          data: {
            labels: data.topics.map((topic) => topic.title),
            datasets: [
              {
                data: data.topics.map((topic) => topic.progress),
                backgroundColor: "#a8c5ae",
                hoverBackgroundColor: "#42685d",
                borderRadius: 6,
                maxBarThickness: 38,
              },
            ],
          },
          options: {
            indexAxis: compact ? "y" : "x",
            maintainAspectRatio: false,
            plugins: {
              legend: { display: false },
              tooltip: {
                callbacks: { label: (context) => ` ${context.raw}% complete` },
                backgroundColor: "#1f302b",
                padding: 11,
                cornerRadius: 8,
              },
            },
            scales: compact
              ? { x: valueScale, y: categoryScale }
              : { x: categoryScale, y: valueScale },
          },
        });
      })
      .catch((error) => {
        document
          .querySelector("#analytics-topic-list")
          ?.replaceChildren(el("div", { className: "error-state", text: error.message }));
      });
  }

  if (page === "dashboard") bindDashboard();
  if (page === "analytics") bindAnalytics();
  if (page === "profile") bindProfile();
})();
