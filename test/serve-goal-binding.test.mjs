// The Goal tool must work in a server session, not only in a terminal.
//
// WHY THIS FILE EXISTS
// --------------------
// `installGoalStore` is a module-level singleton. `startTUI` fills it in for the terminal; the server process never
// starts a terminal, so the store stayed empty — `getGoal()` answered '', `Goal {action:'set'}` wrote into a no-op
// and `clear` found nothing to clear. A goal in a desktop session simply did not exist, while the model was being
// told it did.
//
// `LiveSession.installGoalBinding()` is what fixes that, and it is installed per TURN (turns are serialised on
// `this.running`, so the binding always names the conversation actually running).

import test from 'node:test';
import assert from 'node:assert/strict';
import { installGoalStore } from '../src/tools/goal.js';

// A stand-in for LiveSession's state and install method: the real one needs a socket, a client set and a saved
// session file, none of which the property under test depends on.
function fakeSession() {
  const st = { objective: '', goalPaused: false, goalOwner: 'agent' };
  let saved = 0;
  return {
    state: st,
    saves: () => saved,
    installGoalBinding() {
      const save = () => { saved++; };
      installGoalStore({
        get: () => st.objective || '',
        set: (goal, owner) => {
          st.objective = String(goal || '');
          st.goalOwner = owner === 'user' ? 'user' : 'agent';
          st.goalPaused = false;
          save();
        },
        owner: () => st.goalOwner || 'agent',
        pause: () => { st.goalPaused = true; save(); },
      });
    },
  };
}

test('a server session can set and read a goal', async () => {
  const mod = await import('../src/tools/goal.js');
  const sess = fakeSession();
  sess.installGoalBinding();

  // With no binding the answer would be "Goal set" over an empty store; here it has to round-trip.
  mod.spec.execute({ action: 'set', goal: 'ship 1.1.0' });
  assert.equal(sess.state.objective, 'ship 1.1.0');
  assert.equal(sess.state.goalOwner, 'agent');
  assert.match(mod.spec.execute({ action: 'status' }), /ship 1\.1\.0/);
});

test('the user\'s goal is not erased by clear, and the loop stands down', async () => {
  const mod = await import('../src/tools/goal.js');
  const sess = fakeSession();
  sess.installGoalBinding();
  sess.state.objective = 'what the reader asked for';
  sess.state.goalOwner = 'user';

  const out = mod.spec.execute({ action: 'clear' });
  assert.match(out, /Not cleared/i);
  assert.equal(sess.state.objective, 'what the reader asked for', 'the words survive');
  assert.equal(sess.state.goalPaused, true, 'and the loop stops restarting');
});

test('installing a binding is what makes the tool non-inert', async () => {
  // Without `installGoalBinding` the singleton answers '' — the state the server was in.
  const mod = await import('../src/tools/goal.js');
  installGoalStore({ get: () => '', set: () => {}, owner: () => 'agent' });
  assert.match(mod.spec.execute({ action: 'status' }), /No goal is set/);

  const sess = fakeSession();
  sess.installGoalBinding();
  mod.spec.execute({ action: 'set', goal: 'bound now' });
  assert.match(mod.spec.execute({ action: 'status' }), /bound now/);
});
