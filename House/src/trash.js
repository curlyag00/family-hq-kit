/*
 * trash.js - HS2-8 (2026-11-13), moved onto family-core/trash.js by I2-3 (2026-12-02). House's "Recently deleted": every delete made through crud()
 * (things, tasks, projects, project to-dos, decisions and their criteria / options, pets and their reminders, rooms) first keeps a snapshot; things,
 * projects and decisions also have their uploaded files moved to files-trash. See family-core/trash.js for how it works.
 */
const core = require("../../family-core/trash");

const OWNER = { items: "item", projects: "project", decisions: "decision" };
const tables = {
  items: { owner: "item", label: "name" },
  projects: { owner: "project", label: "name" },
  decisions: { owner: "decision", label: "title" },
  tasks: { label: "title" },
  project_todos: { label: "title" },
  decision_criteria: { label: "name" },
  decision_options: { label: "name" },
  pets: { label: "name" },
  pet_reminders: { label: "title" },
  rooms: { label: "name" },
};

module.exports = { ...core.make({ tables }), OWNER };
