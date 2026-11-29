// Checklist: the example checklist (checklist.example.en.json), compacted. Titles, options and
// required flags are copied from the source; keys are short aliases for the item ids.
// loc = where on site the consultant usually answers it (used to group gaps by location).
import { SCENARIO_PHOTOS, FISCHER_BEATS, HOFFMANN_BEATS, SCENARIO_A_BEATS, SCENARIO_B_BEATS, SCENARIO_C_BEATS, VOICE_BY_VISIT } from './scenarios.js';
import { BRANDT_PHOTOS, BRANDT_BEATS } from './stretch_data.js';

const YN = ['Yes', 'No'];
const R = (key, title, opts, req, loc, desc) => ({ key, type: 'Radio', title, opts, req, loc, desc });
const F = (key, title, req, loc, desc) => ({ key, type: 'Freetext', title, req, loc, desc });
const C = (key, title, opts, loc) => ({ key, type: 'Checkbox', title, opts, req: false, loc });
const I = (key, title, parts, loc, desc) => ({ key, type: 'Image', title, parts, req: parts.some(p => p.req), loc, desc });
const S = (key, title, who, locks = true) => ({ key, type: 'Signature', title, who, locks });
const T = (title) => ({ type: 'Title', title });

export const CHECKLIST = {
  name: 'PV + heat pump offer',
  type: 'h360Offer',
  blocks: [
    { name: 'PV', short: 'PV', color: '#92d050', segments: [
      { name: 'PV: Basic customer information', items: [
        T("Customer's PV product wishes"),
        R('pv_size', 'Desired system size in kWp', ['< 5 kWp', '5-7 kWp', '7-10 kWp', '10-15 kWp', 'As much as possible'], true, 'table', 'How large does the customer imagine the PV system?'),
        R('pv_sem', 'Does the customer want smart energy management?', YN, true, 'table'),
        R('pv_when', 'When should the project be carried out?', ['As soon as possible', 'In 2-3 months', 'In 4-6 months', 'In 6-12 months'], true, 'table'),
        R('pv_comp', 'Competing offer received?', YN, true, 'table', 'Has the customer already received an offer from a competitor?'),
        F('pv_wishes', 'Other customer wishes', false, 'table'),
      ]},
      { name: 'PV: Building and scaffolding', items: [
        T('Building'),
        R('b_listed', 'Is the building listed (heritage protection)?', YN, true, 'table'),
        R('b_owner', 'Ownership', ['Owner and primary residence', 'Owner only', 'Not the owner'], true, 'table', 'Does the customer own the building?'),
        T('Scaffolding'),
        R('b_scaff', 'Can scaffolding be put up?', YN, true, 'outside'),
        I('b_scaffimg', 'Scaffolding area', [{ title: 'Scaffolding area on every side of the house that needs it', req: true }], 'outside', 'Take a photo of the area where the scaffolding will stand'),
        F('b_more', 'More information about the building', false, 'outside'),
        S('sig_b', "Consultant's signature", 'User'),
      ]},
      { name: 'PV: Roof planning', items: [
        T('Roof planning'),
        I('r_img', 'Photos of the roof surfaces', [{ title: 'Roof surfaces to cover', req: true }, { title: 'Roof surfaces not to cover', req: true }], 'outside'),
        F('r_pitch', 'Roof pitch', false, 'outside', 'What is the roof pitch?'),
        R('r_tile', 'Tile type', ['Beaver tail', 'Flat tile', 'Pantile', 'Frankfurt pan tile', 'Other'], true, 'outside'),
        I('r_tileimg', 'Photo of a roof tile', [{ title: 'Roof tile', req: true }], 'outside', 'Take a close-up photo of a roof tile so its type can be identified.'),
        S('sig_r', "Consultant's signature", 'User'),
      ]},
      { name: 'PV: Meter cabinet', items: [
        I('m_img', 'Photos of the meter cabinet', [{ title: 'Open meter cabinet', req: true }], 'hallway', 'Take photos of the open meter cabinet'),
        R('m_repl', 'Meter cabinet replacement', ['Yes', 'No', 'Not sure'], true, 'hallway', 'Does the meter cabinet need replacing?'),
        F('m_no', 'Meter cabinet number', true, 'hallway', "What is the meter cabinet's number?"),
        S('sig_m', "Consultant's signature", 'User'),
      ]},
    ]},
    { name: 'Heat pump', short: 'Heat pump', color: '#425889', segments: [
      { name: 'HP: Basic planning information', items: [
        C('h_hw', 'How is hot water supplied?', ['Hot water storage tank', 'Instantaneous water heater'], 'basement'),
        R('h_st', 'Is there a solar thermal system?', YN, true, 'table'),
        I('h_stimg', 'Photos of the solar thermal system', [{ title: 'Solar thermal system, outside view', req: true }], 'outside', 'Photograph the solar thermal collectors from outside.'),
        F('h_hwmore', 'More information about the hot water', true, 'basement', 'Is there anything else relevant about the hot water supply?'),
        S('sig_h', 'Signature', 'User'),
      ]},
      { name: 'HP: Indoor technical feasibility', items: [
        T('Current heating system'),
        I('i_heat', 'Photos of the current heating system', [{ title: 'Current heating system', req: true }, { title: 'Nameplate of the current heating system', req: true }], 'basement', 'We need photos of the current heating system and its nameplate.'),
        T('New heat pump'),
        F('i_pass', "What are the dimensions of the narrowest and lowest passage on the way to the room where the new heat pump's indoor unit will stand?", true, 'basement', 'These measurements are especially important to make sure the planned heat pump and the storage tank fit into the boiler room and can be carried there.'),
        I('i_loc', "Location of the new heat pump's indoor unit", [{ title: 'Location of the heat pump indoor unit', req: true }], 'basement', 'Document where the new heat pump will stand'),
        I('i_wall', 'Wall penetration, inside', [{ title: 'Wall penetration, inside', req: true }], 'basement', 'Document the planned wall penetration from the boiler room to the outside'),
        F('i_more', 'Anything else noticeable', false, 'basement', 'Document any other important information about the boiler room here'),
        S('sig_ic', 'Signature', 'Customer', false),
        S('sig_iu', 'Signature', 'User'),
      ]},
      { name: 'HP: Outdoor technical feasibility', items: [
        I('o_loc', 'Heat pump location outdoors', [{ title: 'Location, showing some of the surroundings', req: true }], 'outside', "Document where the new heat pump's outdoor unit will stand"),
        I('o_wall', 'Wall penetration, outside', [{ title: 'Wall penetration, outside', req: true }], 'outside', 'Document where the core hole will be drilled from outside'),
        R('o_dist', "How far is the heat pump's location from neighbouring buildings?", ['Detached (> 50 m)', '20-50 m', '10-20 m', '5-10 m', '< 5 m'], true, 'outside'),
        F('o_more', 'More information about the outdoor area', false, 'outside', "Note any other important information for planning the heat pump's outdoor installation"),
        S('sig_o', "Consultant's signature", 'User'),
      ]},
    ]},
    { name: 'Step 1 - Grid operator registration', short: 'Grid · PV', color: '#7b2465', segments: [
      { name: 'PV system', items: [
        T('General customer data'),
        F('g_dob', "Customer's date of birth", false, 'table'),
        R('g_14a', 'Option for reduced grid fees (§ 14a EnWG)', ['Module 1', 'Module 2'], false, 'table'),
        R('g_ctrl', 'Connection to the control box', ['EEBUS (digital)', 'Relay contact'], false, 'hallway'),
        R('g_pv', 'Existing PV system (incl. balcony solar)', YN, false, 'table'),
        F('g_pvdet', 'Details of the existing system (kWp, inverter type, year installed)', false, 'table'),
        T('Meter information'),
        F('g_mno', 'Meter number', false, 'hallway'),
        F('g_mloc', 'Meter location', false, 'hallway'),
        F('g_mboth', 'If meters are merged: both meter numbers', false, 'hallway'),
        R('g_prop', 'Property type', ['Single-family house', 'Multi-family house', 'Semi-detached house', 'Apartment', 'Barn', 'Garage', 'Carport'], false, 'table'),
        R('g_merge', 'Meters need merging?', YN, false, 'hallway'),
        R('g_change', 'Meter change needed?', YN, false, 'hallway'),
        T('Planning documentation'),
        I('g_m18', 'Photo of meter 1.8.0 (readable meter number and reading)', [{ title: 'Meter 1.8.0 (readable meter number and reading)', req: false }], 'hallway', 'Take a clear photo of the meter number and the current 1.8.0 reading (consumption).'),
        I('g_m28', 'Photo of meter 2.8.0 (readable meter number and reading)', [{ title: 'Meter 2.8.0', req: false }], 'hallway', 'If present, photograph the meter number and the 2.8.0 reading (feed-in).'),
        I('g_hak', 'Photo of the service connection box', [{ title: 'Service connection box', req: false }], 'hallway', 'Photograph the closed service connection box. The PV system sticker must be visible.'),
        I('g_poa', 'Photo or file of the power of attorney', [{ title: 'Power of attorney', req: false }], 'table', 'Including IBAN, BIC, bank and account holder'),
        C('g_qc', 'Photo quality check', ['No distracting reflections', 'Correct brightness (adjust the brightness settings)', 'No fingers, shadows or other objects in the picture', 'Important areas photographed from different angles'], 'any'),
      ]},
    ]},
    { name: 'Step 1 - Grid operator registration', short: 'Grid · HP', color: '#ff7a00', segments: [
      { name: 'Heat pump', items: [
        T('General customer data'),
        F('gh_dob', "Customer's date of birth", false, 'table'),
        R('gh_14a', 'Option for reduced grid fees (§ 14a EnWG)', ['Module 1', 'Module 2'], false, 'table'),
        R('gh_ctrl', 'Connection to the control box', ['EEBUS (digital)', 'Relay contact'], false, 'hallway'),
        T('Meter information'),
        F('gh_mno', 'Meter number', false, 'hallway'),
        F('gh_mloc', 'Meter location', false, 'hallway'),
        R('gh_apply', 'Apply for a meter?', YN, false, 'hallway'),
        T('Planning documentation'),
        I('gh_m18', 'Photo of meter 1.8.0 (readable meter number and reading)', [{ title: 'Meter 1.8.0 (readable meter number and reading)', req: false }], 'hallway'),
        I('gh_poa', 'Photo or file of the power of attorney', [{ title: 'Power of attorney', req: false }], 'table', 'Including IBAN, BIC, bank and account holder'),
        C('gh_qc', 'Photo quality check', ['No distracting reflections', 'Correct brightness (adjust the brightness settings)', 'No fingers, shadows or other objects in the picture', 'Important areas photographed from different angles'], 'any'),
      ]},
    ]},
  ],
};

export const LOCS = {
  basement: 'Basement', hallway: 'Hallway', outside: 'Outside', table: 'At the table', any: 'Anywhere',
};

// Example photos from the challenge data set (AI-generated). label = what the copilot "sees".
export const PHOTOS = {
  boiler: { img: 'img/boiler.jpg', label: 'Gas boiler with tank' },
  indoor: { img: 'img/indoor.jpg', label: 'Boiler room, free floor space' },
  wallin: { img: 'img/wallin.jpg', label: 'Boiler room wall, inside' },
  glare: { img: 'img/glare.jpg', label: 'Meter, strong reflection' },
  cabinet: { img: 'img/cabinet.jpg', label: 'Open meter cabinet, screw fuses' },
  meter: { img: 'img/meter.jpg', label: 'Meter display 1.8.0' },
  hak: { img: 'img/hak.jpg', label: 'Service connection box, 3 × 35 A' },
  wallout: { img: 'img/wallout.jpg', label: 'Outside wall above basement window' },
  hploc: { img: 'img/hploc.jpg', label: 'Garden, outdoor unit spot' },
  scaff1: { img: 'img/scaff1.jpg', label: 'Side path along the hedge' },
  scaff2: { img: 'img/scaff2.jpg', label: 'Paved side of the house' },
  blurry: { img: 'img/blurry.jpg', label: 'Blurry, finger in frame' },
  roof: { img: 'img/roof.jpg', label: 'Main roof with dormers' },
  garage: { img: 'img/garage.jpg', label: 'Garage roof, corrugated sheets' },
  tile: { img: 'img/tile.jpg', label: 'Roof tile close-up' },
  closeup: { img: 'img/nameplate.jpg', label: 'Boiler front close-up' },
  ...SCENARIO_PHOTOS,
  ...BRANDT_PHOTOS,
};

export const VF = { basement: 'img/vf_basement.jpg', hallway: 'img/vf_hall.jpg', outside: 'img/vf_garden.jpg', table: 'img/vf_street.jpg' };

const q = (t, who, text) => ({ k: 'quote', t, who, text });
const p = (photo, t) => ({ k: 'photo', photo, t });

// Scripted timeline. Times and quotes are from transcript-1.json (Becker visit).
// test: true marks events invented as test cases (not in the transcript).
export const BEATS = [
  { t: '00:55', loc: 'table', kind: 'speech', ev: q('00:55', 'Mr. Becker', "Honestly, as soon as possible. The old boiler is really struggling."),
    results: [{ item: 'pv_when', value: 'As soon as possible', conf: 'Likely', why: 'The homeowner said it directly.' }] },
  { t: '08:14', loc: 'basement', kind: 'speech', ev: q('08:14', 'You', "The door at the bottom here, that's the tight spot. Seventy-two wide, and, um, one ninety-two high at the frame."),
    results: [{ item: 'i_pass', value: 'Door at the bottom of the basement stairs: 72 cm wide, 192 cm high. Stairs about 85 cm wide.', conf: 'Likely', why: 'You measured and said both numbers (08:04, 08:14).' }] },
  { t: '08:39', loc: 'basement', kind: 'speech', ev: q('08:39', 'You', "A normal buffer tank needs about two ten to stand up, so here we'd need a special, lower tank."),
    results: [{ item: 'i_more', value: 'Boiler room ceiling 202 cm. Needs a low buffer tank (surcharge 715 €).', conf: 'Likely', why: 'Ceiling height and surcharge from your measurement (08:36) and price (08:50).' }],
    flag: { id: 'f_ceiling', level: 'high', title: 'Low cellar ceiling 202 cm (+715 €)', text: 'Normal buffer tank needs ~210 cm; 202 cm boiler room requires a special low buffer tank (+715 € surcharge).', item: 'i_more' } },
  { t: '08:54', loc: 'basement', kind: 'photo', photo: 'boiler',
    results: [{ item: 'i_heat', part: 0, photo: 'boiler', conf: 'Likely', why: 'Whole boiler and tank in frame.' }] },
  { t: '09:11', loc: 'basement', kind: 'speech', ev: q('09:11', 'You', "Okay, got it. Vaillant, two thousand four, twenty-four kilowatts."),
    results: [{ item: 'i_more', value: 'Boiler room ceiling 202 cm. Needs a low buffer tank (surcharge 715 €). Current boiler: Vaillant, 2004, 24 kW (read from the nameplate).', conf: 'Likely', why: 'Nameplate read aloud at 09:11.' }],
    nudge: { id: 'n_nameplate', item: 'i_heat', text: 'Nameplate photo missing. You read it aloud, so take a photo while you are at the boiler.', action: 'Show slot' } },
  { t: '09:31', loc: 'basement', kind: 'speech', ev: q('09:31', 'Mr. Becker', "Up in the attic there's a little shower room, that has its own electric thing on the wall. Instantaneous heater."),
    results: [
      { item: 'h_hw', value: ['Hot water storage tank', 'Instantaneous water heater'], conf: 'Likely', why: '160 L tank heated by the boiler (09:24), plus an electric heater in the attic shower (09:31).', ev: [q('09:24', 'Mr. Becker', "Yes, the boiler heats it. That's a hundred and sixty litres, I think.")] },
      { item: 'h_hwmore', value: '160 L tank heated by the gas boiler, for ground and first floor. Attic shower has its own electric instantaneous heater, used for guests. Tank runs out when there are visitors.', conf: 'Likely', why: 'Summarised from 09:24 to 09:52.' },
    ] },
  { t: '10:19', loc: 'basement', kind: 'photo', photo: 'indoor',
    results: [{ item: 'i_loc', part: 0, photo: 'indoor', conf: 'Likely', why: 'You said the indoor unit goes where the boiler is now (10:19).' }] },
  { t: '10:42', loc: 'basement', kind: 'photo', photo: 'wallin',
    results: [{ item: 'i_wall', part: 0, photo: 'wallin', conf: 'Likely', why: 'Core hole above the window, garden side (10:42).' }] },
  { t: '11:31', loc: 'hallway', kind: 'photo', photo: 'glare', reject: 'Reflection on the cover. Not filed.' },
  { t: '11:40', loc: 'hallway', kind: 'photo', photo: 'cabinet',
    results: [
      { item: 'm_img', part: 0, photo: 'cabinet', conf: 'Likely', why: 'Open meter cabinet, no reflection.' },
      { item: 'm_repl', value: 'Yes', conf: 'Unsure', why: 'Photo shows screw fuses and no free meter space. Not confirmed in the conversation yet.' },
    ],
    flag: { id: 'f_cabinet', level: 'high', title: 'Old meter cabinet', text: 'Screw fuses and no free meter space. Replacement likely needed before PV and heat pump can be connected.', item: 'm_repl' } },
  { t: '12:07', loc: 'hallway', kind: 'speech', ev: q('11:56', 'Mr. Becker', "It used to be three flats. When we bought it we turned it into one house."),
    results: [
      { item: 'g_prop', value: 'Single-family house', conf: 'Likely', why: '"So it\'s a single-family house now." "Yes. Just us." (12:04)' },
      { item: 'b_owner', value: 'Owner and primary residence', conf: 'Unsure', why: 'They bought the house and live there, but ownership was not asked directly.' },
    ] },
  { t: '12:36', loc: 'hallway', kind: 'speech', ev: q('12:36', 'You', "One E S Y, one one six one, two zero four nine three seven."),
    results: [
      { item: 'g_merge', value: 'Yes', conf: 'Likely', why: '"Okay, so two active meters. Then we\'d merge those into one." (12:27)' },
      { item: 'g_mno', value: '1ESY 1161 2049 37', conf: 'Likely', why: 'Main meter number, read aloud.' },
      { item: 'gh_mno', value: '1ESY 1161 2049 37', conf: 'Likely', why: 'Same main meter as in Grid · PV.' },
      { item: 'g_mboth', value: '1ESY 1161 2049 37 (main), 1EMH 0015 8823 06 (attic)', conf: 'Likely', why: 'Both numbers read aloud (12:36, 13:00).' },
    ],
    flag: { id: 'f_merge', level: 'medium', title: 'Two active meters to merge', text: 'Merge main meter (1ESY 1161 2049 37) and attic meter (1EMH 0015 8823 06) into one two-way meter.', item: 'g_merge' } },
  { t: '12:42', loc: 'hallway', kind: 'photo', photo: 'meter',
    results: [
      { item: 'g_m18', part: 0, photo: 'meter', conf: 'Likely', why: 'Meter number and 1.8.0 reading readable.' },
      { item: 'gh_m18', part: 0, photo: 'meter', conf: 'Likely', why: 'Same photo, also needed for the heat pump registration.' },
      { item: 'g_m28', status: 'na', reason: '"No two point eight point zero, obviously, nothing fed in yet." (12:56)' },
    ] },
  { t: '13:12', loc: 'hallway', kind: 'speech', ev: q('13:12', 'You', "Honestly, this whole cabinet has to go. No room for the PV, old fuses, it won't get past the grid operator."),
    results: [
      { item: 'm_repl', value: 'Yes', conf: 'Likely', why: 'Photo (11:40) and your statement (13:12) agree.' },
      { item: 'g_change', value: 'Yes', conf: 'Likely', why: '"The grid operator swaps the meter for a two-way meter anyway." (13:24)' },
      { item: 'g_mloc', value: 'Hallway, under the basement stairs', conf: 'Likely', why: 'Homeowner at 11:12.' },
      { item: 'gh_mloc', value: 'Hallway, under the basement stairs', conf: 'Likely', why: 'Homeowner at 11:12.' },
    ],
    flag: { id: 'f_cabinet', level: 'high', title: 'Old meter cabinet (+3,500 €)', text: 'Replacement needed: photo and your statement agree. New cabinet quoted at 3,500 €.', item: 'm_repl' } },
  { t: '13:40', loc: 'hallway', kind: 'photo', photo: 'hak',
    results: [{ item: 'g_hak', part: 0, photo: 'hak', conf: 'Likely', why: 'Closed grey box, main fuse 3 × 35 A visible.' }],
    nudge: { id: 'n_cabno', item: 'm_no', text: 'Before you leave the hallway: meter cabinet number is still open. It is usually on the cabinet label.', action: 'Answer' } },
  { t: '14:09', loc: 'hallway', kind: 'speech', ev: q('14:09', 'Mr. Becker', "Then module one. I don't want yet another meter in there."),
    results: [
      { item: 'g_14a', value: 'Module 1', conf: 'Likely', why: 'Homeowner chose it after your explanation (13:51).' },
      { item: 'gh_14a', value: 'Module 1', conf: 'Likely', why: 'Same decision.' },
      { item: 'gh_apply', value: 'No', conf: 'Likely', why: '"Then no separate meter for the heat pump. Noted." (14:13)' },
    ] },
  { t: '14:50', loc: 'outside', kind: 'photo', photo: 'wallout',
    results: [{ item: 'o_wall', part: 0, photo: 'wallout', conf: 'Likely', why: 'Wall behind the boiler room, above the window (14:47).' }] },
  { t: '15:19', loc: 'outside', kind: 'photo', photo: 'hploc',
    results: [{ item: 'o_loc', part: 0, photo: 'hploc', conf: 'Likely', why: 'Unit spot with some surroundings (15:19).' }] },
  { t: '15:52', loc: 'outside', kind: 'speech', ev: q('15:52', 'You', "About fourteen metres to their house."),
    results: [
      { item: 'o_dist', value: '10-20 m', conf: 'Likely', why: 'You paced 14 m.' },
      { item: 'o_more', value: 'Unit on the ground on a small foundation, ground is level. About 7 m of pipe from the core hole (included). Rhubarb bed has to move.', conf: 'Likely', why: 'From 10:59 to 16:04.' },
    ] },
  { t: '16:32', loc: 'outside', kind: 'photo', photo: 'scaff1', ev2: q('16:32', 'You', "Between wall and hedge, one fifty. That's enough."),
    results: [
      { item: 'b_scaffimg', part: 0, photo: 'scaff1', conf: 'Likely', why: 'Hedge side, 1.50 m between wall and hedge.' },
      { item: 'b_scaff', value: 'Yes', conf: 'Likely', why: '"Between wall and hedge, one fifty. That\'s enough." (16:32)' },
    ] },
  { t: '16:47', loc: 'outside', kind: 'photo', photo: 'scaff2',
    results: [{ item: 'b_scaffimg', part: 0, photo: 'scaff2', conf: 'Likely', why: 'Terrace side, paving.' }] },
  { t: '17:05', loc: 'outside', kind: 'photo', photo: 'blurry', reject: 'Blurry, finger in the frame. Not filed.', test: true },
  { t: '19:12', loc: 'outside', kind: 'photo', photo: 'roof',
    results: [{ item: 'r_img', part: 0, photo: 'roof', conf: 'Likely', why: 'Drone still, both main roof faces with dormers.' }] },
  { t: '19:15', loc: 'outside', kind: 'photo', photo: 'garage', test: true,
    results: [{ item: 'r_img', part: 1, photo: 'garage', conf: 'Likely', why: '"The garage roof we leave out." (19:12)' }],
    flag: { id: 'f_asbestos', level: 'high', title: 'Possible asbestos on garage roof', text: 'Garage roof looks like corrugated fibre cement. Old sheets may contain asbestos. Ask how old the garage roof is.', item: 'r_img' } },
  { t: '19:24', loc: 'outside', kind: 'speech', ev: q('19:24', 'You', "The drone says twenty-eight degrees. So a bit steeper than I thought."),
    results: [{ item: 'r_pitch', value: '28° (drone measurement)', conf: 'Likely', why: 'Drone reading, replaces your earlier estimate of 25°.' }] },
  { t: '19:29', loc: 'outside', kind: 'speech', ev: q('19:29', 'Mr. Becker', "And the tiles, are those a problem? They're beaver tails, I think."),
    results: [{ item: 'r_tile', value: 'Beaver tail', conf: 'Unsure', why: 'Homeowner guess ("I think"). No tile photo yet.' }] },
  { t: '20:40', loc: 'outside', kind: 'photo', photo: 'tile',
    results: [
      { item: 'r_tileimg', part: 0, photo: 'tile', conf: 'Likely', why: 'Close-up of a single tile.' },
      { item: 'r_tile', status: 'conflict', value: 'Frankfurt pan tile', conf: 'Likely', why: 'The photo shows interlocking concrete tiles with a double wave, typical of Frankfurt pan tiles. Beaver tails are flat with a round end. A photo usually beats a spoken guess.',
        alt: { value: 'Beaver tail', ev: [q('19:29', 'Mr. Becker', "They're beaver tails, I think.")] } },
    ] },
  { t: '21:44', loc: 'table', kind: 'speech', ev: q('21:44', 'Mr. Becker', "I don't need the whole roof covered. Ten, eleven is plenty for us."),
    results: [{ item: 'pv_size', value: '10-15 kWp', conf: 'Likely', why: 'Homeowner: 10 to 11 kWp. Your plan: 24 modules, 10.8 kWp (21:30).' }] },
  { t: '22:06', loc: 'table', kind: 'speech', ev: q('22:06', 'Mr. Becker', "No, nothing here. Only at the company."),
    results: [
      { item: 'g_pv', value: 'No', conf: 'Likely', why: 'Asked about PV and a balcony module on this house (22:02).' },
      { item: 'h_st', value: 'No', conf: 'Unsure', why: 'Homeowner was only thinking about solar thermal (01:59). None was mentioned on the roof.' },
      { item: 'h_stimg', status: 'na', reason: 'No solar thermal system.', ai: true },
    ],
    nudge: { id: 'n_listed', item: 'b_listed', text: 'Ask while you are at the table: is the building listed?', action: 'Answer' } },
  { t: '22:45', loc: 'table', kind: 'speech', ev: q('22:45', 'Mr. Becker', "That, yes. That makes sense. Just not the stock exchange tariff."),
    results: [
      { item: 'pv_sem', value: 'Yes', conf: 'Likely', why: 'Agreed to the energy manager. Rejected the dynamic tariff.' },
      { item: 'pv_wishes', value: 'Battery wanted (10 kWh) with backup power, important to the customer. Energy manager yes, no dynamic tariff. No wallbox for now.', conf: 'Likely', why: 'From 22:19 to 22:58.' },
    ] },
  { t: '25:12', loc: 'table', kind: 'speech', ev: q('25:12', 'Mrs. Becker', "My brother had an offer made. He's at twenty-five thousand."),
    results: [{ item: 'pv_comp', status: 'review', why: 'An offer was mentioned, but it was her brother\'s, for his own house. Ask whether the Beckers have one.' }] },
  { t: '26:50', loc: 'table', kind: 'speech', ev: q('26:50', 'Mr. Becker', "Realistically, beginning of next year. So four, five, six months from now. Not before."),
    results: [{ item: 'pv_when', value: 'In 4-6 months', conf: 'Likely', why: 'Later and more specific than the first answer (00:55).' }] },
  { t: '28:38', loc: 'table', kind: 'speech', ev: q('28:38', 'Mrs. Becker', "Seventeenth of March, sixty-six."),
    results: [
      { item: 'g_dob', value: '17 March 1966 (Mrs. Becker, electricity contract holder)', conf: 'Likely', why: '"The electricity contract is in my name." (28:32)' },
      { item: 'gh_dob', value: '17 March 1966 (Mrs. Becker, electricity contract holder)', conf: 'Likely', why: 'Same contract holder.' },
    ] },
  { t: '28:43', loc: 'table', kind: 'speech', ev: q('28:43', 'You', "I'll send that with the offer, you fill it in and send it back."),
    results: [
      { item: 'g_poa', status: 'after', reason: 'Sent with the offer, homeowner returns it.' },
      { item: 'gh_poa', status: 'after', reason: 'Sent with the offer, homeowner returns it.' },
      { item: 'g_qc', value: ['No distracting reflections', 'Correct brightness (adjust the brightness settings)', 'No fingers, shadows or other objects in the picture'], conf: 'Unsure', onlyOwnEv: true, ev: [p('cabinet', '11:40'), p('meter', '12:42'), p('hak', '13:40')], why: 'Filed meter & cabinet photos passed the quality check. Two earlier attempts (reflection and blurry finger) were rejected.' },
      { item: 'gh_qc', value: ['No distracting reflections', 'Correct brightness (adjust the brightness settings)', 'No fingers, shadows or other objects in the picture'], conf: 'Unsure', onlyOwnEv: true, ev: [p('cabinet', '11:40'), p('meter', '12:42'), p('hak', '13:40')], why: 'Same verified meter and cabinet photos.' },
    ] },
  { t: '29:00', loc: 'table', kind: 'end', nudge: { id: 'n_end', text: 'Conversation ended. Check the open gaps before you leave the house.', action: 'Review gaps', go: 'gaps' } },
];

export const SCRIPTS = {
  fischer: FISCHER_BEATS,
  hoffmann: HOFFMANN_BEATS,
  becker: BEATS,
  scenario_a: SCENARIO_A_BEATS,
  scenario_b: SCENARIO_B_BEATS,
  scenario_c: SCENARIO_C_BEATS,
  brandt: BRANDT_BEATS,
};
export const beatsOf = v => {
  if (v && typeof v === 'object' && Array.isArray(v.customBeats)) return v.customBeats;
  return SCRIPTS[typeof v === 'string' ? v : v?.visit] || [];
};

// Today's visits: Reonic transcripts 1–3 (Becker, Fischer, Hoffmann), Copilot Scenarios A, B, C, plus Custom Conditional Checklist (Brandt).
export const VISITS = [
  { id: 'fischer', time: '09:00', name: 'Mr. and Mrs. Fischer', title: 'First appointment - PV, battery and heat pump', place: 'Lindenweg 12, Kleinmachnow', tags: ['PV', 'Battery', 'Heat pump', 'Wallbox'], transcript: 'transcript-2', phone: '+49 171 4829104', email: 'rolf.fischer@example.de' },
  { id: 'hoffmann', time: '11:30', name: 'Mr. and Mrs. Hoffmann', title: 'First appointment - replacing oil heating with a heat pump', place: 'Birkenstraße 3, Teltow', tags: ['Heat pump'], transcript: 'transcript-3', phone: '+49 172 3910482', email: 'h.hoffmann@example.de' },
  { id: 'becker', time: '14:30', name: 'Mr. and Mrs. Becker', title: 'First appointment - heat pump and PV', place: 'Gartenweg 21, Falkensee', tags: ['Heat pump', 'PV', 'Battery'], transcript: 'transcript-1', phone: '+49 170 8841209', email: 's.becker@example.de' },
  { id: 'scenario_a', time: '16:00', name: 'Mr. Hoffmann · Scenario A', title: 'Site visit - PV, battery and heat pump (Hoffmann)', place: 'Suburban detached house · Baseline', tags: ['PV', 'Battery', 'Heat pump'], transcript: 'scenario-a', phone: '+49 176 5501928', email: 'hoffmann.home@example.de' },
  { id: 'scenario_b', time: '17:00', name: 'Mrs. Wagner & son · Scenario B', title: 'Site visit - PV and heat pump (Wagner, old town)', place: 'Old town · Hazards & conflicts', tags: ['PV', 'Heat pump'], transcript: 'scenario-b', phone: '+49 175 9012844', email: 'karl.wagner@example.de' },
  { id: 'scenario_c', time: '18:00', name: 'Mr. and Mrs. Keller · Scenario C', title: 'Site visit - PV and battery (Keller, semi-detached)', place: 'Semi-detached house · Gaps & noise', tags: ['PV', 'Battery'], transcript: 'scenario-c', phone: '+49 173 6194021', email: 'julia.keller@example.de' },
  { id: 'brandt', time: '19:15', name: 'Mr. Brandt · Custom Checklist', title: 'Flat-roof PV survey (conditionalAction template)', place: 'Industriestraße 8 · Custom schema', tags: ['PV', 'Custom schema'], transcript: 'visit-08-conditional', checklistId: 'conditional', phone: '+49 174 2289103', email: 'm.brandt@example.de' },
];

// Simulated voice answers per visit (with sensible fallbacks by field type).
export const VOICE = VOICE_BY_VISIT.becker;
export function voiceSampleOf(visit, key, m) {
  const byV = VOICE_BY_VISIT[visit]?.[key];
  if (byV) return byV;
  if (m.type === 'Radio') return { text: `We agreed on ${m.opts[0].toLowerCase()}.`, value: m.opts[0] };
  if (m.type === 'Checkbox') return { text: `Includes ${m.opts[0].toLowerCase()}.`, value: [m.opts[0]] };
  return { text: 'Checked on site — standard setup, no special issues.', value: 'Standard setup, no special issues.' };
}
