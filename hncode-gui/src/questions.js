// AskUserQuestion in the GUI.
//
// The tool blocks until `cfg.askQuestion` resolves with `{ [questionText]: label }`. This module
// owns that dialog: one question at a time, its options as rows, and always a free-text field
// because the tool's contract says the user gets one for free — it must not be one of the
// model's option slots.
//
// A dismissal is an EMPTY MAP, never a vote for the first option: the tool's documentation is
// explicit that dismissing is not agreement with the recommendation.

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

export function createQuestionDialog({ t, $, onWaiting }) {
  let session = null;      // { questions, index, answers, sessionId, id, multi, picked }
  let onDone = null;
  // A SECOND QUESTION MUST NOT REPLACE THE FIRST: the model that asked it blocks until the
  // tool resolves, and a silently dropped question leaves it waiting out its own timeout.
  const queuedQuestions = [];

  /** Show question `index` of the current batch. */
  function paint() {
    const q = session.questions[session.index];
    if (!q) { finish(); return; }

    $('#qHeader').textContent = q.header || t('question.title');
    $('#qText').textContent = q.question;
    $('#qProgress').textContent = session.questions.length > 1
      ? `${session.index + 1}/${session.questions.length}`
      : '';

    const box = $('#qOptions');
    box.textContent = '';

    // A multiple-choice question starts with nothing picked; single-choice answers as soon as a
    // row is clicked, because that is what a radio list does.
    session.picked = new Set();
    for (const opt of q.options || []) {
      const row = el('button', 'q-option');
      row.type = 'button';

      const name = el('span', 'q-option-label', opt.label);
      row.appendChild(name);
      if (opt.description) row.appendChild(el('span', 'q-option-desc', opt.description));

      row.addEventListener('click', () => {
        if (q.multiSelect) {
          if (session.picked.has(opt.label)) session.picked.delete(opt.label);
          else session.picked.add(opt.label);
          box.querySelectorAll('.q-option').forEach((n) => {
            n.classList.toggle('on', session.picked.has(n.dataset.label));
          });
          return;
        }
        session.answers[q.question] = opt.label;
        advance();
      });
      row.dataset.label = opt.label;
      box.appendChild(row);
    }

    // The free-text row. A `freeText` question has no options at all, so the field is the whole
    // answer and takes focus.
    const other = $('#qOther');
    other.value = '';
    other.placeholder = (q.options && q.options.length) ? t('question.other') : t('question.freeText');
    $('#qNext').textContent = session.index === session.questions.length - 1
      ? t('question.submit') : t('question.next');
    if (q.freeText) requestAnimationFrame(() => other.focus());
    else requestAnimationFrame(() => { const f = box.querySelector('.q-option'); if (f) f.focus(); });
  }

  /** Record the current question's answer and move on. */
  function advance() {
    const q = session.questions[session.index];
    const other = $('#qOther').value.trim();

    // The typed answer wins over a picked option: someone who types is correcting the list.
    if (other) session.answers[q.question] = other;
    else if (q.multiSelect && session.picked.size) {
      session.answers[q.question] = [...session.picked].join(', ');
    }

    session.index++;
    paint();
  }

  /** Send whatever has been answered and close. */
  function finish() {
    const box = $('#questionSheet');
    if (box) box.hidden = true;
    if (!session) return;
    const payload = { ...session.answers };
    const done = onDone;
    const { sessionId, id } = session;
    session = null;
    if (done) done({ sessionId, id, answers: payload });
    if (onWaiting) onWaiting(false);
    showNextQuestion();
  }

  /** The next queued question, if any. */
  function showNextQuestion() {
    if (session) return;
    const next = queuedQuestions.shift();
    if (!next) return;
    open(next);
  }

  /** The model asked something. */
  function open({ sessionId, id, questions }) {
    // ONE AT A TIME. The dialog asks a single question and the tool waits on it, so a second
    // request waits here rather than overwriting the one being answered.
    if (session) { queuedQuestions.push({ sessionId, id, questions }); return; }
    if (!Array.isArray(questions) || !questions.length) {
      // Nothing to ask: answer with an empty map rather than leave the model blocked.
      if (onDone) onDone({ sessionId, id, answers: {} });
      showNextQuestion();
      return;
    }
    session = { sessionId, id, questions, index: 0, answers: {} };
    $('#questionSheet').hidden = false;
    // THE WINDOW TITLE CARRIES IT TOO: a question blocks the tool exactly like an approval
    // does, and a window behind another application would otherwise look idle.
    if (onWaiting) onWaiting(true);
    paint();
  }

  function dismiss() {
    // An empty map, not a vote for the recommendation — see the header.
    session = session ? { ...session, answers: {} } : null;
    finish();
  }

  // Escape dismisses, which is the only way out of a blocking dialog.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && session) { e.preventDefault(); dismiss(); }
  });

  $('#qNext')?.addEventListener('click', () => advance());
  $('#qDismiss')?.addEventListener('click', () => dismiss());
  // Enter submits the question rather than the whole batch.
  $('#qOther')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); advance(); }
  });

  /** Wire the delivery: the dialog produces answers, this hands them back to the caller. */
  function setDelivery(fn) { onDone = fn; }

  /**
   * DISMISS WITHOUT ANSWERING. close (finish) submits whatever answers were picked, which is
   * right for the Next button and wrong for a session switch — half an answer is still an
   * answer the model never asked for. This drops the state and tells the CLI nothing.
   */
  function cancel() {
    const box = document.querySelector('#questionSheet');
    if (box) box.hidden = true;
    session = null;
    queuedQuestions.length = 0;
    if (onWaiting) onWaiting(false);
  }

  return { open, setDelivery, close: finish, cancel };
}
