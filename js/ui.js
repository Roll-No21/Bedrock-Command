/**
 * ui.js
 * -----------------------------------------------------------------------------
 * Chat interface: history log, autocomplete panel, ghost-text template,
 * keyboard controls and the Clear Chat dialog. All command logic lives in
 * engine.js — this module only renders and wires the DOM.
 * ---------------------------------------------------------------------------
 */

import { validateCommand, getSuggestions, parseLine, activeWord } from './engine.js';

const MAX_VISIBLE = 60;

export function initApp(db, loadError = null) {
  const chatLog = document.getElementById('chatLog');
  const inputForm = document.getElementById('inputForm');
  const cmdInput = document.getElementById('cmdInput');
  const inputMirror = document.getElementById('inputMirror');
  const suggestionsBox = document.getElementById('suggestions');
  const suggestionHints = document.getElementById('suggestionHints');
  const suggestionList = document.getElementById('suggestionList');
  const suggestionMore = document.getElementById('suggestionMore');
  const clearChatBtn = document.getElementById('clearChatBtn');
  const clearModal = document.getElementById('clearModal');
  const cancelClearBtn = document.getElementById('cancelClearBtn');
  const confirmClearBtn = document.getElementById('confirmClearBtn');
  const dataStatus = document.getElementById('dataStatus');

  // ---- state -------------------------------------------------------------
  const history = [];
  let histPos = 0; // history.length == "typing something new"
  let draft = '';
  let selIndex = 0;
  let dismissed = false;
  let navigating = false;
  let composing = false;
  let historyBrowsing = false; // arrows stay in history mode until the user edits
  let lastSug = null;
  let visibleItems = [];
  let lastFocused = null;

  // ---- boot --------------------------------------------------------------
  const gameVersionEl = document.getElementById('gameVersion');
  const gameVersion = gameVersionEl ? gameVersionEl.textContent.trim() : '';
  const versionNote = gameVersion ? ` (${gameVersion})` : '';
  if (loadError) {
    dataStatus.textContent = 'Data error';
    dataStatus.classList.add('status-error');
    systemEntry(`Could not load mojang-commands.json — ${loadError}`, true);
    systemEntry('Autocomplete and validation are disabled until the file is available.', true);
  } else {
    const st = db.stats;
    dataStatus.textContent = `${st.commands} commands · ${st.enums} enums`;
    systemEntry(
      `Command data loaded from mojang-commands.json${versionNote} — ${st.commands} commands, ` +
        `${st.aliases} aliases, ${st.enums} enums (${st.enumValues} values). Type / to begin.`
    );
    systemEntry(
      'This is a simulator: commands are validated against the file, not run in a world. ' +
        'Unofficial fan project — not affiliated with Mojang.'
    );
  }

  if (db && window.matchMedia('(pointer: fine)').matches) cmdInput.focus();

  // ---- chat log ----------------------------------------------------------

  function systemEntry(message, isError = false) {
    const entry = document.createElement('div');
    entry.className = 'entry entry-system';
    const line = document.createElement('div');
    line.className = isError ? 'entry-result err' : 'entry-result sys';
    line.textContent = message;
    entry.appendChild(line);
    chatLog.appendChild(entry);
    scrollChat();
  }

  function chatMessageEntry(text) {
    const entry = document.createElement('div');
    entry.className = 'entry';
    const line = document.createElement('div');
    line.className = 'chat-msg';
    const name = document.createElement('span');
    name.className = 'chat-name';
    name.textContent = '<Player> ';
    line.appendChild(name);
    line.appendChild(document.createTextNode(text));
    entry.appendChild(line);
    chatLog.appendChild(entry);
    scrollChat();
  }

  function commandEntry(cmdText, result) {
    const entry = document.createElement('div');
    entry.className = 'entry';

    const cmdLine = document.createElement('div');
    cmdLine.className = 'entry-cmd';
    cmdLine.textContent = cmdText;
    entry.appendChild(cmdLine);

    const status = document.createElement('div');
    status.className = `entry-result ${result.ok ? 'ok' : 'err'}`;
    status.textContent = result.ok ? 'Successful' : result.error.message;
    entry.appendChild(status);

    if (!result.ok && result.error.detail) {
      const detail = document.createElement('div');
      detail.className = 'entry-detail';
      detail.textContent = result.error.detail;
      entry.appendChild(detail);
    }

    chatLog.appendChild(entry);
    scrollChat();
  }

  function scrollChat() {
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  // ---- sending -----------------------------------------------------------

  inputForm.addEventListener('submit', (e) => {
    e.preventDefault();
    send();
  });

  function send() {
    const raw = cmdInput.value;
    const text = raw.trim();
    if (!text) return;

    if (text.startsWith('/')) {
      if (!db) {
        commandEntry(text, {
          ok: false,
          error: {
            message: 'Command data unavailable — mojang-commands.json failed to load.',
            detail: 'Reload the page once the file is reachable.',
          },
        });
      } else {
        commandEntry(text, validateCommand(db, text));
      }
    } else {
      chatMessageEntry(text);
    }

    history.push(text);
    histPos = history.length;
    draft = '';
    historyBrowsing = false;
    navigating = true;
    cmdInput.value = '';
    navigating = false;
    dismissed = false;
    selIndex = 0;
    refresh();
    cmdInput.focus();
  }

  // ---- suggestions & ghost text ------------------------------------------

  function refresh() {
    const value = cmdInput.value;
    const cursor = cmdInput.selectionStart != null ? cmdInput.selectionStart : value.length;
    lastSug = db && !composing ? getSuggestions(db, value, cursor) : null;
    if (dismissed) lastSug = null;
    renderGhost(cursor);
    renderSuggestions();
  }

  function renderGhost(cursor) {
    const value = cmdInput.value;
    inputMirror.textContent = value;
    const ghost = lastSug && lastSug.ghost && cursor === value.length ? lastSug.ghost : '';
    if (ghost) {
      const span = document.createElement('span');
      span.className = 'ghost';
      span.textContent = ghost;
      inputMirror.appendChild(span);
    }
    inputMirror.scrollLeft = cmdInput.scrollLeft;
  }

  function renderSuggestions() {
    const sug = lastSug;
    const show = sug && (sug.items.length || sug.hints.length);
    if (!show) {
      suggestionsBox.hidden = true;
      visibleItems = [];
      return;
    }
    suggestionsBox.hidden = false;

    // hint strip
    suggestionHints.textContent = '';
    if (sug.hints.length) {
      suggestionHints.textContent = sug.hints.slice(0, 4).join('  ');
      suggestionHints.hidden = false;
    } else {
      suggestionHints.hidden = true;
    }

    // rows
    visibleItems = sug.items.slice(0, MAX_VISIBLE);
    if (selIndex >= visibleItems.length) selIndex = 0;
    suggestionList.textContent = '';
    let sawAppend = false;
    visibleItems.forEach((item, i) => {
      if (item.mode === 'append' && !sawAppend) {
        sawAppend = true;
        const sep = document.createElement('li');
        sep.className = 'suggestion-sep';
        sep.textContent = 'next arguments';
        suggestionList.appendChild(sep);
      }
      const li = document.createElement('li');
      li.className = 'suggestion-item' + (i === selIndex ? ' selected' : '');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', i === selIndex ? 'true' : 'false');
      li.dataset.index = String(i);

      const value = document.createElement('span');
      value.className = 'sug-value';
      value.textContent = item.text;
      li.appendChild(value);

      const label = document.createElement('span');
      label.className = 'sug-label';
      label.textContent = item.label || '';
      li.appendChild(label);

      suggestionList.appendChild(li);
    });

    // overflow note
    const rest = sug.items.length - visibleItems.length;
    suggestionMore.textContent = rest > 0 ? `+${rest} more — keep typing to filter` : '';
    suggestionMore.hidden = rest <= 0;

    const selected = suggestionList.querySelector('.suggestion-item.selected');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  function applyItem(item) {
    const value = cmdInput.value;
    const cursor = cmdInput.selectionStart != null ? cmdInput.selectionStart : value.length;
    const tokens = parseLine(value);
    const active = activeWord(tokens, cursor);

    if (item.mode === 'append') {
      const insertAt = active.end;
      const insert = ' ' + item.text;
      cmdInput.value = value.slice(0, insertAt) + insert + value.slice(insertAt);
      const pos = insertAt + insert.length;
      cmdInput.setSelectionRange(pos, pos);
    } else {
      cmdInput.value = value.slice(0, active.start) + item.text + value.slice(active.end);
      const pos = active.start + item.text.length;
      cmdInput.setSelectionRange(pos, pos);
    }
    dismissed = false;
    selIndex = 0;
    historyBrowsing = false;
    refresh();
    cmdInput.focus();
  }

  // ---- input events ------------------------------------------------------

  cmdInput.addEventListener('input', () => {
    if (!navigating) {
      histPos = history.length;
      draft = '';
      historyBrowsing = false;
    }
    dismissed = false;
    selIndex = 0;
    refresh();
  });

  cmdInput.addEventListener('compositionstart', () => {
    composing = true;
  });
  cmdInput.addEventListener('compositionend', () => {
    composing = false;
    refresh();
  });

  cmdInput.addEventListener('click', refresh);
  cmdInput.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
    refresh();
  });
  cmdInput.addEventListener('scroll', () => {
    inputMirror.scrollLeft = cmdInput.scrollLeft;
  });

  cmdInput.addEventListener('keydown', (e) => {
    const open = !suggestionsBox.hidden && visibleItems.length > 0;

    switch (e.key) {
      case 'ArrowDown':
        if (historyBrowsing) {
          e.preventDefault();
          historyNav(1);
        } else if (open) {
          e.preventDefault();
          selIndex = (selIndex + 1) % visibleItems.length;
          renderSuggestions();
        } else {
          e.preventDefault();
          historyNav(1);
        }
        break;
      case 'ArrowUp':
        if (historyBrowsing) {
          e.preventDefault();
          historyNav(-1);
        } else if (open) {
          e.preventDefault();
          selIndex = (selIndex - 1 + visibleItems.length) % visibleItems.length;
          renderSuggestions();
        } else {
          e.preventDefault();
          historyNav(-1);
        }
        break;
      case 'Tab':
        if (open) {
          e.preventDefault();
          applyItem(visibleItems[selIndex]);
        }
        break;
      case 'Escape':
        if (!suggestionsBox.hidden) {
          e.preventDefault();
          dismissed = true;
          refresh();
        }
        break;
      default:
        break;
    }
  });

  function historyNav(dir) {
    if (!history.length) return;
    historyBrowsing = true;
    if (histPos === history.length && dir < 0) draft = cmdInput.value;
    let np = histPos + (dir < 0 ? -1 : 1);
    if (np < 0) np = 0;
    if (np > history.length) np = history.length;
    histPos = np;
    navigating = true;
    cmdInput.value = histPos === history.length ? draft : history[histPos];
    cmdInput.setSelectionRange(cmdInput.value.length, cmdInput.value.length);
    navigating = false;
    dismissed = false;
    selIndex = 0;
    refresh();
  }

  // ---- suggestion pointer interaction ------------------------------------
  // mousedown keeps focus in the input; click (incl. tap) applies the row.

  suggestionList.addEventListener('mousemove', (e) => {
    const li = e.target.closest('.suggestion-item');
    if (!li) return;
    const idx = Number(li.dataset.index);
    if (idx !== selIndex) {
      selIndex = idx;
      renderSuggestions();
    }
  });

  suggestionList.addEventListener('mousedown', (e) => {
    // Keep focus in the input for mouse users; touch keeps its default tap flow.
    if (e.target.closest('.suggestion-item')) e.preventDefault();
  });
  suggestionList.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') e.stopPropagation();
  });

  suggestionList.addEventListener('click', (e) => {
    const li = e.target.closest('.suggestion-item');
    if (!li) return;
    const idx = Number(li.dataset.index);
    if (visibleItems[idx]) applyItem(visibleItems[idx]);
  });

  // ---- clear chat dialog -------------------------------------------------

  clearChatBtn.addEventListener('click', () => {
    lastFocused = document.activeElement;
    clearModal.hidden = false;
    cancelClearBtn.focus();
  });

  function closeModal() {
    clearModal.hidden = true;
    if (lastFocused && lastFocused.focus) lastFocused.focus();
    else cmdInput.focus();
  }

  cancelClearBtn.addEventListener('click', closeModal);
  clearModal.addEventListener('click', (e) => {
    if (e.target === clearModal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !clearModal.hidden) {
      e.preventDefault();
      closeModal();
    }
  });

  confirmClearBtn.addEventListener('click', () => {
    chatLog.textContent = '';
    closeModal();
  });

  // first paint
  refresh();
}
