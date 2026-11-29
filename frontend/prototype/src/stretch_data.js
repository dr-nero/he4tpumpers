// Stretch-goal datasets & custom checklist templates (Reonic.txt Section 7):
// 1. Custom checklist template with conditionalAction show/hide rules (visit_08_conditional_pv_only)
// 2. Canonical example checklist JSON for UUID-accurate structured export (Reonic.txt Section 6)
// 3. Multi-source homeowner follow-up emails/messages per visit
// 4. On-site free-form consultant voice memos per visit

import conditionalChecklistJson from './fixtures/conditional_pv_hp_checklist.json';
import exampleChecklistJson from '../../../fixtures/reonic/checklist/checklist.example.en.json';
import brandtTranscriptJson from './fixtures/visit-08-transcript.json';

export const CONDITIONAL_CHECKLIST_RAW = conditionalChecklistJson;
export const EXAMPLE_CHECKLIST_RAW = exampleChecklistJson;
export const BRANDT_TRANSCRIPT = brandtTranscriptJson;

export const BRANDT_PHOTOS = {
  r_89lk0k: {
    img: 'img/r_89lk0k.jpg',
    file: 'Gemini_Generated_Image_89lk0k89lk0k89lk.jpeg',
    label: 'Flat gravel roof with vent pipe & hatch',
  },
  r_qej4l7: {
    img: 'img/r_qej4l7.jpg',
    file: 'Gemini_Generated_Image_qej4l7qej4l7qej4.jpeg',
    label: 'Modern Hager meter cabinet, DIN-rail breakers',
  },
};

const q = (t, who, text) => ({ k: 'quote', t, who, text });

// Scripted timeline for visit_08_conditional_pv_only (Mr. Brandt · Custom Conditional Checklist)
export const BRANDT_BEATS = [
  {
    t: '00:14', loc: 'table', kind: 'speech',
    ev: q('00:14', 'Mr. Brandt', "Correct, solar PV only. Our district heating is staying, so we don't need a heat pump at all."),
    results: [
      { item: 'c1000000-0000-4000-8000-000000000002', value: ['Solar PV'], conf: 'Likely', why: 'Customer requested Solar PV only; Heat Pump Survey block stays hidden via conditionalAction.' },
    ],
  },
  {
    t: '00:31', loc: 'table', kind: 'speech',
    ev: q('00:31', 'Mr. Brandt', 'No, nothing yet. This will be our first solar installation.'),
    results: [
      { item: 'c1000000-0000-4000-8000-000000000003', value: 'No', conf: 'Likely', why: 'No existing PV system -> Existing PV array specification stays hidden via conditionalAction.' },
    ],
  },
  {
    t: '00:55', loc: 'outside', kind: 'photo', photo: 'r_89lk0k',
    ev2: q('00:55', 'Mr. Brandt', 'Yes, exactly, flat gravel roof with the vent pipe and hatch. I took you up the ladder so you can photograph it clearly.'),
    results: [
      { item: 'c2000000-0000-4000-8000-000000000001', value: 'Flat roof (gravel / membrane)', conf: 'Likely', why: 'Flat gravel-ballasted roof -> Tile profile question is automatically hidden via conditionalAction: hide.' },
      { item: 'c2000000-0000-4000-8000-000000000003', part: 0, photo: 'r_89lk0k', conf: 'Likely', why: 'Clear photo of target flat gravel roof surface.' },
    ],
  },
  {
    t: '01:11', loc: 'hallway', kind: 'photo', photo: 'r_qej4l7',
    ev2: q('01:11', 'You', 'Modern white Hager cabinet with digital meter, modern DIN-rail breakers, and a clean lower connection compartment. No cabinet replacement needed.'),
    results: [
      { item: 'c2000000-0000-4000-8000-000000000004', part: 0, photo: 'r_qej4l7', conf: 'Likely', why: 'Open solar-ready Hager meter cabinet.' },
      { item: 'c2000000-0000-4000-8000-000000000005', value: 'No', conf: 'Likely', why: 'Upgraded 3 years ago with modern DIN-rail breakers (01:28).' },
    ],
  },
  {
    t: '01:35', loc: 'table', kind: 'end',
    nudge: { id: 'n_end_brandt', text: 'Custom conditional checklist complete. Review visible items.', action: 'Review items', go: 'gaps' },
  },
];

// Stretch Goal 3: Homeowner emails & follow-up messages filling fields the visit didn't cover
export const FOLLOW_UP_EMAILS = {
  becker: {
    id: 'mail_becker',
    channel: 'Email',
    from: 'Sabine Becker <s.becker@example.de>',
    subject: 'Re: Site visit today — cabinet label & heritage status',
    sentAt: 'Today · 17:40',
    body: `Hi!\n\nThanks again for the thorough walkthrough today. Here are the open details we checked after you left:\n- Meter cabinet number (label inside the door): Z417\n- Listed building (heritage protection): No — confirmed not listed\n- Competing offer received: No (only my brother had one for his own house)\n- Ownership: Owner and primary residence\n- Control box connection: EEBUS (digital)\n\nBest regards,\nSabine & Thomas Becker`,
  },
  fischer: {
    id: 'mail_fischer',
    channel: 'Email',
    from: 'Rolf Fischer <rolf.fischer@example.de>',
    subject: 'Grid registration details — Lindenweg 12',
    sentAt: 'Today · 12:15',
    body: `Hello,\n\nAs promised, here are the remaining details for the grid registration:\n- Customer date of birth: 12.05.1968 (Rolf Fischer)\n- Meter cabinet number in basement: K-12\n- Control box connection: EEBUS (digital)\n- Competing offer received: No\n\nBest,\nRolf Fischer`,
  },
  hoffmann: {
    id: 'mail_hoffmann',
    channel: 'Email',
    from: 'Heinrich Hoffmann <h.hoffmann@example.de>',
    subject: 'Cellar meter cabinet label — Birkenstraße 3',
    sentAt: 'Today · 14:05',
    body: `Good afternoon,\n\nI checked the metal tag at the top of our cellar meter cabinet with a torch:\n- Meter cabinet number: H-04\n- Property type: Semi-detached / mid-terrace house\n\nLooking forward to the heat pump offer on Monday.\nHeinrich Hoffmann`,
  },
  scenario_a: {
    id: 'mail_scen_a',
    channel: 'Email',
    from: 'Mr. Hoffmann <hoffmann.home@example.de>',
    subject: 'Follow-up details for PV + Heat Pump offer',
    sentAt: 'Today · 18:10',
    body: `Hi,\n\nQuick reply with the two open items:\n- Meter cabinet number: MSB-16\n- Competing offer received: No, you are the first company we invited\n- Control box connection: EEBUS (digital)\n\nThanks,\nMr. Hoffmann`,
  },
  scenario_b: {
    id: 'mail_scen_b',
    channel: 'Email',
    from: 'Karl Wagner (Owner) <karl.wagner@example.de>',
    subject: 'Owner confirmation & city heritage office reply',
    sentAt: 'Today · 19:20',
    body: `Hello,\n\nMy son forwarded your questions to me at the rehab clinic:\n- City building office confirmed our house is NOT listed: No heritage protection\n- Meter cabinet number: None on old wooden board (new cabinet to be installed)\n- Control box connection for new cabinet: EEBUS (digital)\n\nRegards,\nKarl Wagner`,
  },
  scenario_c: {
    id: 'mail_scen_c',
    channel: 'Email',
    from: 'Julia Keller <julia.keller@example.de>',
    subject: 'Re: Missing meter reading & PV wishes (Keller)',
    sentAt: 'Today · 20:05',
    photo: 'meter',
    body: `Hi!\n\nSorry the hallway cabinet was so dark earlier! Here are the missing details and a clear meter photo:\n- Customer date of birth: 14.08.1982 (Julia Keller)\n- Meter cabinet number: K-08\n- Meter number confirmed: 1EBZ0100477361\n- Desired system size: 7-10 kWp\n- Smart energy management: Yes\n- Listed building: No\n- Ownership: Owner and primary residence\n- Grid fee option (§ 14a EnWG): Module 1 via EEBUS (digital)\n\nBest,\nJulia & Marc Keller`,
  },
  brandt: {
    id: 'mail_brandt',
    channel: 'Email',
    from: 'Markus Brandt <m.brandt@example.de>',
    subject: 'Flat-roof PV survey confirmation',
    sentAt: 'Today · 19:00',
    body: `Hi, confirming Solar PV only on our flat gravel garage roof, no existing PV system, and the upgraded Hager cabinet needs no replacement.`,
  },
};

// Stretch Goal 2: Free-form consultant on-site voice memos (multi-field extraction)
export const SITE_VOICE_MEMOS = {
  becker: {
    file: 'voice_memo_becker_exit.webm',
    duration: '0:16',
    text: 'Quick voice note leaving the Becker house: cabinet label inside the door is Z417, building is not listed, no competing offer for their house, and electrician will wire the control box via EEBUS digital.',
  },
  fischer: {
    file: 'voice_memo_fischer_basement.webm',
    duration: '0:15',
    text: 'Site note at Lindenweg 12: basement meter cabinet number is K-12, Rolf Fischer date of birth 12 May 1968, no competing PV offer, and control box uses EEBUS digital.',
  },
  hoffmann: {
    file: 'voice_memo_hoffmann_cellar.webm',
    duration: '0:14',
    text: 'Note on Birkenstraße 3: cellar cabinet tag reads H-04, 1980 Ferraris cabinet needs electrician check, and outdoor heat pump sits 1.10 m from the drainage pump shaft.',
  },
  scenario_a: {
    file: 'voice_memo_hoffmann_baseline.webm',
    duration: '0:12',
    text: 'Quick note: 2016 cabinet label is MSB-16 with free meter field, no competing offer received, and control box will use EEBUS digital.',
  },
  scenario_b: {
    file: 'voice_memo_wagner_hazards.webm',
    duration: '0:18',
    text: 'Site memo old town Wagner: boiler room has only a wall-hung gas combi boiler, instantaneous water heater with no storage tank. Corrugated garage roof likely asbestos, narrow 64 cm cellar door, and new cabinet will use EEBUS digital.',
  },
  scenario_c: {
    file: 'voice_memo_keller_gaps.webm',
    duration: '0:17',
    text: 'Leaving Keller semi-detached: customer wants 7-10 kWp PV with smart energy management yes, owner and primary residence, not a listed building, timeline in 6-12 months after June bonus.',
  },
  brandt: {
    file: 'voice_memo_brandt_flatroof.webm',
    duration: '0:11',
    text: 'Flat gravel roof PV survey for Brandt: Solar PV only, no existing PV, flat roof membrane and gravel, modern Hager meter cabinet needs no replacement.',
  },
};
