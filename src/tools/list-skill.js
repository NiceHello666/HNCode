// ListSkill tool: names every installed skill so the model can tell whether a stored
// procedure already covers the job. The full text still arrives through ActivateSkill.

import { listSkills } from '../skills.js';

export const spec = {
  name: 'ListSkill',
  description: [
    'List the installed skills, with the name and description of each.',
    '',
    'Call this on a HARD problem before solving it from scratch: review, refactor, debug a failure,',
    'design a UI, write a PR. If a skill fits the job, load it with ActivateSkill and follow it.',
    'The list is not in the system prompt, so this call is how you see what is available.',
  ].join('\n'),
  parameters: {
    type: 'object',
    properties: {},
  },
  async execute() {
    const all = listSkills();
    if (!all.length) return 'No skills are installed. The user can add one with /import-skill.';
    return all.map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`).join('\n');
  },
};
