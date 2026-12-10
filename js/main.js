/**
 * main.js — boot the simulator: load mojang-commands.json, then start the UI.
 * Failures degrade gracefully: the chat still renders and explains the problem.
 */

import { loadCommandDatabase } from './command-db.js';
import { initApp } from './ui.js';

async function boot() {
  try {
    const db = await loadCommandDatabase('mojang-commands.json');
    initApp(db);
  } catch (err) {
    initApp(null, err && err.message ? err.message : String(err));
  }
}

boot();
