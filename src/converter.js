'use strict';

const { instrumentForProgram, drumForNote, LIMITS } = require('./mappings');

const BROADCAST_NAME = 'play';
const BROADCAST_ID = 'b_play';

function clamp (v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function numStr (v) {
    const n = Number(v);
    if (!isFinite(n)) return '0';

    return String(Math.round(n * 10000) / 10000);
}

function volumeTable (layers) {
    if (layers <= 1) return [100];
    if (layers === 2) return [100, 70];
    if (layers === 3) return [100, 78, 56];
    return [100, 82, 66, 50];
}

function extractNotes (midi, options) {
    const events = [];
    midi.tracks.forEach(track => {
        track.events.forEach((ev, order) => {
            if (ev.type === 'channel') {
                events.push(Object.assign({}, ev, { trackIndex: track.index, order }));
            }
        });
    });

    events.sort((a, b) => (a.tick - b.tick) || (a.trackIndex - b.trackIndex) || (a.order - b.order));

    const channels = Array.from({ length: 16 }, (_, idx) => ({
        channel: idx,
        program: 0,
        sustain: false,
        pitchBendSemitones: 0,
        active: new Map(), 
        sustained: [] 
    }));

    const notes = [];
    const minNoteSec = options.minNoteSec;
    const tickToSec = midi.tickToSec;
    const totalSec = midi.durationSec;

    function openNote (ch, pitch, velocity, rawPitch, ev) {
        const startSec = tickToSec(ev.tick);
        if (ch.channel === 9) {
            notes.push({
                isDrum: true,
                startSec,
                endSec: startSec + 0.0005,
                pitch: rawPitch,
                drum: drumForNote(rawPitch),
                velocity: Math.max(1, velocity),
                program: 0,
                track: ev.trackIndex,
                channel: 9
            });
            return;
        }
        const shift = options.pitchBend ? ch.pitchBendSemitones : 0;
        const state = {
            startSec,
            velocity: Math.max(1, velocity),
            program: ch.program,
            pitch: clamp(rawPitch + shift, LIMITS.NOTE_MIN, LIMITS.NOTE_MAX),
            track: ev.trackIndex,
            channel: ev.channel
        };
        if (!ch.active.has(rawPitch)) ch.active.set(rawPitch, []);
        ch.active.get(rawPitch).push(state);
    }

    function closeNote (ch, rawPitch, ev, reason) {
        if (ch.channel === 9) return;
        const stack = ch.active.get(rawPitch);
        if (!stack || stack.length === 0) return;
        const state = stack.pop();
        let endSec;
        if (reason === 'sustain') {
            state.keyReleased = true;
            ch.sustained.push(state);
            return;
        }
        endSec = Math.max(state.startSec + minNoteSec, tickToSec(ev.tick));
        notes.push(Object.assign({}, state, { isDrum: false, endSec }));
    }

    function releaseSustained (ch, ev) {
        const endSec = tickToSec(ev.tick);
        const stillHeld = [];
        for (const state of ch.sustained) {
            if (state.keyReleased) {
                notes.push(Object.assign({}, state, {
                    isDrum: false,
                    endSec: Math.max(state.startSec + minNoteSec, endSec)
                }));
            } else {
                stillHeld.push(state);
            }
        }
        ch.sustained = stillHeld;
    }

    for (const ev of events) {
        const ch = channels[ev.channel];
        switch (ev.command) {
        case 0x90:
            if (ev.data2 > 0) {
                openNote(ch, ev.data1, ev.data2, ev.data1, ev);
            } else {
                closeNote(ch, ev.data1, ev, ch.sustain ? 'sustain' : 'off');
            }
            break;
        case 0x80:
            closeNote(ch, ev.data1, ev, ch.sustain ? 'sustain' : 'off');
            break;
        case 0xc0:
            ch.program = ev.data1 & 0x7f;
            break;
        case 0xb0:
            if (ev.data1 === 64) {
                const wasSustaining = ch.sustain;
                ch.sustain = ev.data2 >= 64;
                if (wasSustaining && !ch.sustain) releaseSustained(ch, ev);
            }
            break;
        case 0xe0: {
            const raw = ((ev.data2 << 7) | ev.data1) - 8192;
            ch.pitchBendSemitones = Math.round((raw / 8192) * 2);
            break;
        }
        default:
            break;
        }
    }


    for (const ch of channels) {
        for (const stack of ch.active.values()) {
            for (const state of stack) {
                notes.push(Object.assign({}, state, {
                    isDrum: false,
                    endSec: Math.max(state.startSec + minNoteSec, totalSec)
                }));
            }
        }
        for (const state of ch.sustained) {
            notes.push(Object.assign({}, state, {
                isDrum: false,
                endSec: Math.max(state.startSec + minNoteSec, totalSec)
            }));
        }
    }

    notes.sort((a, b) => (a.startSec - b.startSec) || (a.endSec - b.endSec));
    return notes;
}

function assignVelocityLayer (note, layers) {
    const velNorm = Math.pow(clamp(note.velocity, 1, 127) / 127, 0.75);
    return clamp(layers - 1 - Math.floor(velNorm * layers), 0, layers - 1);
}


function allocateLanes (notes, tolerance, capacity) {
    const lanes = []; 
    const sorted = notes.slice().sort((a, b) => (a.startSec - b.startSec) || (a.endSec - b.endSec));

    for (const note of sorted) {
        let best = -1;
        for (let i = 0; i < lanes.length; i++) {
            if (lanes[i].lastEnd <= note.startSec - tolerance) {
                if (best === -1 || lanes[i].lastEnd > lanes[best].lastEnd) best = i;
            }
        }
        if (best !== -1) {
            lanes[best].notes.push(note);
            lanes[best].lastEnd = note.endSec;
        } else if (capacity && lanes.length >= capacity) {
            let victim = 0;
            for (let i = 1; i < lanes.length; i++) {
                if (lanes[i].lastEnd < lanes[victim].lastEnd) victim = i;
            }
            const lane = lanes[victim];
            const last = lane.notes[lane.notes.length - 1];
            last.endSec = Math.max(last.startSec + 0.001, Math.min(last.endSec, note.startSec));
            lane.lastEnd = last.endSec;
            lane.notes.push(note);
            lane.lastEnd = note.endSec;
        } else {
            lanes.push({ lastEnd: note.endSec, notes: [note] });
        }
    }
    return lanes.map(l => l.notes);
}

function computeMaxPolyphony (notes) {
    const points = [];
    for (const n of notes) {
        if (n.endSec <= n.startSec) continue;
        points.push({ t: n.startSec, d: 1 });
        points.push({ t: n.endSec, d: -1 });
    }
    points.sort((a, b) => (a.t - b.t) || (a.d - b.d));
    let cur = 0;
    let max = 0;
    for (const p of points) {
        cur += p.d;
        if (cur > max) max = cur;
    }
    return max;
}

class BlockWriter {
    constructor () {
        this.blocks = {};
        this.counter = 0;
        this.tails = new Map(); 
        this.variables = {};
    }

    uid (prefix) {
        this.counter++;
        return `${prefix || 'b'}${this.counter}`;
    }

    addHat (opcode, x, y, fields, inputs) {
        const id = this.uid('h');
        this.blocks[id] = {
            opcode,
            next: null,
            parent: null,
            inputs: inputs || {},
            fields: fields || {},
            shadow: false,
            topLevel: true,
            x: Math.round(x),
            y: Math.round(y)
        };
        this.tails.set(id, id);
        return id;
    }

    append (hatId, spec) {
        const parentId = this.tails.get(hatId) || hatId;
        const id = this.uid('b');
        const block = {
            opcode: spec.opcode,
            next: null,
            parent: parentId,
            inputs: {},
            fields: spec.fields || {},
            shadow: false,
            topLevel: false
        };
        this.blocks[id] = block;
        if (spec.numInputs) {
            for (const [name, value] of Object.entries(spec.numInputs)) {
                block.inputs[name] = [1, [4, numStr(value)]];
            }
        }
        if (spec.menuInputs) {
            for (const [name, menu] of Object.entries(spec.menuInputs)) {
                block.inputs[name] = this.addMenu(id, menu.opcode, menu.field, menu.value);
            }
        }
        if (spec.rawInputs) {
            Object.assign(block.inputs, spec.rawInputs);
        }
        this.blocks[parentId].next = id;
        this.tails.set(hatId, id);
        return id;
    }

    addMenu (parentId, opcode, fieldName, value) {
        const id = this.uid('m');
        this.blocks[id] = {
            opcode,
            next: null,
            parent: parentId,
            inputs: {},
            fields: { [fieldName]: [String(value)] },
            shadow: true,
            topLevel: false
        };
        return [1, id];
    }

    addReporter (opcode, parentId, fields, numInputs) {
        const id = this.uid('r');
        const block = {
            opcode,
            next: null,
            parent: parentId,
            inputs: {},
            fields: fields || {},
            shadow: false,
            topLevel: false
        };
        if (numInputs) {
            for (const [name, value] of Object.entries(numInputs)) {
                block.inputs[name] = [1, [4, numStr(value)]];
            }
        }
        this.blocks[id] = block;
        return id;
    }

    defineVar (name, initial) {
        const id = `v_${name}`;
        this.variables[id] = [name, String(initial)];
        return { name, id };
    }

    appendControl (hatId, opcode, inputs) {
        const id = this.append(hatId, { opcode, rawInputs: inputs });
        this.tails.set(id, id);
        return id;
    }
}


class CompactWriter {
    constructor () {
        this.blocks = {};
        this.counter = 0;
        this.variables = {};
        this.lists = {};
    }

    uid (prefix) {
        this.counter++;
        return `${prefix || 'c'}${this.counter}`;
    }

    add (opcode, cfg) {
        const c = cfg || {};
        const id = this.uid('c');
        const block = {
            id,
            opcode,
            next: null,
            parent: c.parent ? (c.parent.id || c.parent) : null,
            inputs: c.inputs || {},
            fields: c.fields || {},
            shadow: !!c.shadow,
            topLevel: !!c.topLevel
        };
        if (block.topLevel) {
            block.x = Math.round(c.x || 0);
            block.y = Math.round(c.y || 0);
        }
        this.blocks[id] = block;
        return block;
    }

    link (from, to) {
        from.next = to.id;
        to.parent = from.id;
    }

    addMenu (parentId, opcode, fieldName, value) {
        const id = this.uid('m');
        this.blocks[id] = {
            opcode,
            next: null,
            parent: parentId,
            inputs: {},
            fields: { [fieldName]: [String(value)] },
            shadow: true,
            topLevel: false
        };
        return id;
    }

    defineVar (name, initial) {
        const id = `v_${name}`;
        this.variables[id] = [name, String(initial)];
        return { name, id };
    }

    defineList (name, items) {
        const id = `l_${name}`;
        this.lists[id] = [name, items.map(String)];
        return { name, id };
    }

    itemOf (list, idxVar, owner) {
        return this.add('data_itemoflist', {
            parent: owner.id,
            fields: { LIST: [list.name, list.id] },
            inputs: { INDEX: [1, [12, idxVar.name, idxVar.id]] }
        }).id;
    }
}

function buildCompactLane (writer, lists, idxVar, opts, stepCount, x, y) {
    const { at, dur, note, inst } = lists;

    const hat = writer.add('event_whenbroadcastreceived', {
        topLevel: true,
        x, y,
        fields: { BROADCAST_OPTION: [BROADCAST_NAME, BROADCAST_ID] }
    });
    const setIdx = writer.add('data_setvariableto', {
        fields: { VARIABLE: [idxVar.name, idxVar.id] },
        inputs: { VALUE: [1, [4, '1']] }
    });
    const repeat = writer.add('control_repeat', {
        inputs: { TIMES: [1, [4, String(stepCount)]] }
    });
    writer.link(hat, setIdx);
    writer.link(setIdx, repeat);

    const waitGate = writer.add('control_wait_until', { parent: repeat });
    const gt = writer.add('operator_gt', { parent: waitGate });
    const timer = writer.add('sensing_timer', { parent: gt.id });
    gt.inputs.OPERAND1 = [2, timer.id];
    gt.inputs.OPERAND2 = [2, writer.itemOf(at, idxVar, gt)];
    waitGate.inputs.CONDITION = [2, gt.id];
    repeat.inputs.SUBSTACK = [2, waitGate.id];

    const ifPlay = writer.add('control_if', { parent: waitGate });
    const gtPlay = writer.add('operator_gt', { parent: ifPlay, inputs: { OPERAND2: [1, [4, '-1']] } });
    gtPlay.inputs.OPERAND1 = [2, writer.itemOf(inst, idxVar, gtPlay)];
    ifPlay.inputs.CONDITION = [2, gtPlay.id];
    writer.link(waitGate, ifPlay);

    const ifElse = writer.add('control_if_else', { parent: ifPlay });
    const eqDrum = writer.add('operator_equals', { parent: ifElse, inputs: { OPERAND2: [1, [4, '0']] } });
    eqDrum.inputs.OPERAND1 = [2, writer.itemOf(inst, idxVar, eqDrum)];
    ifElse.inputs.CONDITION = [2, eqDrum.id];

    let drumBlock;
    if (opts.useMidiBlocks) {
        drumBlock = writer.add('midiPlayDrumForBeats', { parent: ifElse });
        drumBlock.inputs.DRUM = [2, writer.itemOf(note, idxVar, drumBlock)];
    } else {
        drumBlock = writer.add('music_playDrumForBeats', { parent: ifElse });
        drumBlock.inputs.DRUM = [3, writer.itemOf(note, idxVar, drumBlock),
            writer.addMenu(drumBlock.id, 'music_menu_DRUM', 'DRUM', 2)];
    }
    drumBlock.inputs.BEATS = [2, writer.itemOf(dur, idxVar, drumBlock)];

    let setInst;
    if (opts.useMidiBlocks) {
        setInst = writer.add('midiSetInstrument', { parent: ifElse });
        setInst.inputs.INSTRUMENT = [2, writer.itemOf(inst, idxVar, setInst)];
    } else {
        setInst = writer.add('music_setInstrument', { parent: ifElse });
        setInst.inputs.INSTRUMENT = [3, writer.itemOf(inst, idxVar, setInst),
            writer.addMenu(setInst.id, 'music_menu_INSTRUMENT', 'INSTRUMENT', 1)];
    }
    const playNote = writer.add('music_playNoteForBeats', { parent: setInst });
    playNote.inputs.NOTE = [2, writer.itemOf(note, idxVar, playNote)];
    playNote.inputs.BEATS = [2, writer.itemOf(dur, idxVar, playNote)];
    writer.link(setInst, playNote);

    ifElse.inputs.SUBSTACK = [2, drumBlock.id];
    ifElse.inputs.SUBSTACK2 = [2, setInst.id];
    ifPlay.inputs.SUBSTACK = [2, ifElse.id];

    const changeIdx = writer.add('data_changevariableby', {
        parent: ifPlay,
        fields: { VARIABLE: [idxVar.name, idxVar.id] },
        inputs: { VALUE: [1, [4, '1']] }
    });
    writer.link(ifPlay, changeIdx);
}

function laneToStepData (lane, opts, secToBeats) {
    const at = [];
    const dur = [];
    const note = [];
    const inst = [];
    const drumBeats = LIMITS.BEAT_MIN;
    for (const n of lane) {
        at.push(numStr(n.startSec));
        if (n.isDrum) {
            dur.push(numStr(drumBeats));
            note.push(String(opts.useMidiBlocks ? n.pitch : n.drum));
            inst.push('0');
        } else {
            dur.push(numStr(secToBeats(n.endSec - n.startSec)));
            note.push(String(n.pitch));
            inst.push(String(opts.useMidiBlocks ? n.program + 1 : instrumentForProgram(n.program)));
        }
    }
    return { at, dur, note, inst };
}


function buildCompactSprite (name, volume, lanes, opts, secToBeats) {
    const writer = new CompactWriter();
    lanes.forEach((lane, laneIndex) => {
        const tag = `${laneIndex}`;
        const idxVar = writer.defineVar(`idx${tag}`, 1);
        const data = laneToStepData(lane, opts, secToBeats);
        const lists = {
            at: writer.defineList(`at${tag}`, data.at),
            dur: writer.defineList(`dur${tag}`, data.dur),
            note: writer.defineList(`note${tag}`, data.note),
            inst: writer.defineList(`inst${tag}`, data.inst)
        };
        const x = 40 + (laneIndex % 6) * 460;
        const y = 40 + Math.floor(laneIndex / 6) * 620;
        buildCompactLane(writer, lists, idxVar, opts, data.at.length, x, y);
    });
    for (const block of Object.values(writer.blocks)) {
        delete block.id;
    }
    return { name, volume, blocks: writer.blocks, variables: writer.variables, lists: writer.lists, laneCount: lanes.length };
}


function laneToSteps (lane, secToBeatAbs, secToBeats) {
    const steps = [];
    const drumBeats = LIMITS.BEAT_MIN;
    for (const n of lane) {
        steps.push({
            t: secToBeatAbs(n.startSec),
            dur: n.isDrum ? drumBeats : secToBeats(n.endSec - n.startSec),
            isDrum: !!n.isDrum,
            pitch: n.pitch,
            drum: n.drum,
            program: n.program
        });
    }
    return steps;
}

function stepsEqual (a, b, tol) {
    return Math.abs(a.dur - b.dur) <= tol &&
        a.isDrum === b.isDrum && a.pitch === b.pitch &&
        a.drum === b.drum && a.program === b.program;
}

function seqMatch (steps, a, b, len, tol) {
    for (let i = 0; i < len; i++) {
        if (steps[a + i].repeat || steps[b + i].repeat) return false;
        if (!stepsEqual(steps[a + i], steps[b + i], tol)) return false;
        const relA = i ? steps[a + i].t - steps[a].t : 0;
        const relB = i ? steps[b + i].t - steps[b].t : 0;
        if (Math.abs(relA - relB) > tol) return false;
    }
    return Math.abs((steps[a + len - 1].t - steps[a].t) - (steps[b + len - 1].t - steps[b].t)) <= tol;
}


function compressPhrases (steps, maxPasses, maxLen, tol) {
    tol = tol || 0;
    let items = steps.slice();
    for (let pass = 0; pass < (maxPasses || 8); pass++) {
        let best = null;
        const n = items.length;
        const maxPhrase = Math.min(maxLen || 40, Math.floor(n / 2));
        for (let len = maxPhrase; len >= 2; len--) {
            for (let i = 0; i + len <= n; i++) {
                let k = 1;
                while (i + (k + 1) * len <= n && seqMatch(items, i + k * len, i, len, tol)) k++;
                if (k >= 2) {
                    const gain = (k - 1) * len - 2; 
                    if (!best || gain > best.gain) best = { i, len, k, gain };
                }
            }
        }
        if (!best || best.gain <= 0) break;
        const node = {
            repeat: best.k,
            body: items.slice(best.i, best.i + best.len),
            span: items[best.i + best.len].t - items[best.i].t
        };
        items = [...items.slice(0, best.i), node, ...items.slice(best.i + best.k * best.len)];
    }
    return items;
}


function emitWaitUntil (writer, chainId, targetSec, baseVar, offsetSec) {
    const waitId = writer.append(chainId, { opcode: 'control_wait_until' });
    const gtId = writer.addReporter('operator_gt', waitId);
    const gt = writer.blocks[gtId];
    const timerId = writer.addReporter('sensing_timer', gtId);
    gt.inputs.OPERAND1 = [2, timerId];
    if (baseVar && Math.abs(offsetSec) > 1e-6) {
        const addId = writer.addReporter('operator_add', gtId, {}, { NUM2: offsetSec });
        const varId = writer.addReporter('data_variable', addId, { VARIABLE: [baseVar.name, baseVar.id] });
        writer.blocks[addId].inputs.NUM1 = [2, varId];
        gt.inputs.OPERAND2 = [2, addId];
    } else if (baseVar) {
        const varId = writer.addReporter('data_variable', gtId, { VARIABLE: [baseVar.name, baseVar.id] });
        gt.inputs.OPERAND2 = [2, varId];
    } else {
        gt.inputs.OPERAND2 = [1, [4, numStr(targetSec)]];
    }
    writer.blocks[waitId].inputs.CONDITION = [2, gtId];
}

function emitStep (writer, chainId, step, opts, instrumentFixed) {
    if (step.isDrum) {
        if (opts.useMidiBlocks) {
            writer.append(chainId, {
                opcode: 'midiPlayDrumForBeats',
                numInputs: { DRUM: step.pitch, BEATS: step.dur }
            });
        } else {
            writer.append(chainId, {
                opcode: 'music_playDrumForBeats',
                numInputs: { BEATS: step.dur },
                menuInputs: { DRUM: { opcode: 'music_menu_DRUM', field: 'DRUM', value: step.drum } }
            });
        }
    } else {
        const inst = instrumentForProgram(step.program);
        if (!instrumentFixed) {
            if (opts.useMidiBlocks) {
                writer.append(chainId, {
                    opcode: 'midiSetInstrument',
                    numInputs: { INSTRUMENT: step.program + 1 }
                });
            } else {
                writer.append(chainId, {
                    opcode: 'music_setInstrument',
                    menuInputs: {
                        INSTRUMENT: { opcode: 'music_menu_INSTRUMENT', field: 'INSTRUMENT', value: inst }
                    }
                });
            }
        }
        writer.append(chainId, {
            opcode: 'music_playNoteForBeats',
            numInputs: { NOTE: step.pitch, BEATS: step.dur }
        });
    }
}

function emitPhraseItems (writer, chainId, items, opts, instrumentFixed, baseVar, secPerBeat, baseStartBeat) {
    if (!items.length) return null;
    const startTail = writer.tails.get(chainId) || chainId;
    for (const item of items) {
        if (item.repeat) {
            const groupStartBeat = item.body[0].t;
            writer.append(chainId, {
                opcode: 'data_setvariableto',
                fields: { VARIABLE: [baseVar.name, baseVar.id] },
                numInputs: { VALUE: groupStartBeat * secPerBeat }
            });
            const repId = writer.appendControl(chainId, 'control_repeat', {
                TIMES: [1, [4, String(item.repeat)]]
            });
            const bodyFirst = emitPhraseItems(
                writer, repId, item.body, opts, instrumentFixed, baseVar, secPerBeat, groupStartBeat
            );
            writer.append(repId, {
                opcode: 'data_changevariableby',
                fields: { VARIABLE: [baseVar.name, baseVar.id] },
                numInputs: { VALUE: item.span * secPerBeat }
            });
            writer.blocks[repId].inputs.SUBSTACK = [2, bodyFirst];
            writer.blocks[repId].next = null;
            writer.tails.set(chainId, repId);
        } else {
            if (baseVar && baseStartBeat !== undefined) {
                emitWaitUntil(writer, chainId, 0, baseVar, (item.t - baseStartBeat) * secPerBeat);
            } else {
                emitWaitUntil(writer, chainId, item.t * secPerBeat, null, 0);
            }
            emitStep(writer, chainId, item, opts, instrumentFixed);
        }
    }
    return writer.blocks[startTail].next;
}

/**
 * 小彩蛋~！
 * @returns {{stageBlocks: object, sprites: Array, stats: object}}
 */
function convertMidiToBlocks (midi, options) {
    const opts = Object.assign({
        maxVoices: 20,
        velocityLayers: 4,
        overlapTolerance: 0.015,
        minNoteSec: 0.02,
        pitchBend: false,
        useMidiBlocks: false,
        compact: undefined,
        phraseTolerance: 0.01
    }, options);

    const warnings = [];
    opts.maxVoices = clamp(Math.round(opts.maxVoices), 1, 24);
    if (options.maxVoices > 24) {
        warnings.push('Only one copy of the Music extension can play up to 30 notes at once; voices capped at 24.');
    }
    opts.velocityLayers = clamp(Math.round(opts.velocityLayers), 1, 4);
    opts.overlapTolerance = clamp(Number(opts.overlapTolerance) || 0, 0, 0.1);
    opts.minNoteSec = clamp(Number(opts.minNoteSec) || 0.02, 0.001, 1);

    const rawNotes = extractNotes(midi, opts);
    if (rawNotes.length === 0) {
        throw new Error('MIDI file contains no playable notes');
    }


    let layers = opts.velocityLayers;
    let allLanes = [];
    let layerNotes = [];
    for (;;) {
        layerNotes = rawNotes.map(n => Object.assign({}, n, { layer: assignVelocityLayer(n, layers) }));
        allLanes = [];
        for (let l = 0; l < layers; l++) {
            const notesInLayer = layerNotes.filter(n => n.layer === l);
            const lanes = allocateLanes(notesInLayer, opts.overlapTolerance, 0);
            for (const lane of lanes) allLanes.push({ layer: l, notes: lane });
        }
        if (allLanes.length <= opts.maxVoices || layers === 1) break;
        layers--;
    }
    if (allLanes.length > opts.maxVoices) {

        allLanes = allocateLanes(layerNotes, opts.overlapTolerance, opts.maxVoices)
            .map(notes => ({ layer: 0, notes }));
        warnings.push(`Polyphony exceeds ${opts.maxVoices} voices; overlapping notes were shortened to fit Scratch's 30-note limit.`);
    }


    const initialBpm = midi.tempoMap[0].bpm;
    let stageBpm = clamp(Math.round(initialBpm * 100) / 100, LIMITS.TEMPO_MIN, LIMITS.TEMPO_MAX);
    const maxNoteSec = Math.max(...rawNotes.filter(n => !n.isDrum).map(n => n.endSec - n.startSec), 0);
    const maxBeatsAtInitial = maxNoteSec * stageBpm / 60;
    if (maxBeatsAtInitial > LIMITS.BEAT_MAX) {
        stageBpm = clamp(Math.ceil((maxNoteSec * 60 / LIMITS.BEAT_MAX) * 100) / 100, LIMITS.TEMPO_MIN, LIMITS.TEMPO_MAX);
        warnings.push(`Adjusted Scratch tempo to ${stageBpm} BPM so that long notes fit the 100-beat block limit.`);
    }
    const secToBeatAbs = sec => sec * stageBpm / 60;
    const secToBeats = sec => clamp(secToBeatAbs(sec), LIMITS.BEAT_MIN, LIMITS.BEAT_MAX);
    const secPerBeat = 60 / stageBpm;


    const stageWriter = new BlockWriter();
    const flag = stageWriter.addHat('event_whenflagclicked', 40, 40, {}, {});
    stageWriter.append(flag, {
        opcode: 'music_setTempo',
        numInputs: { TEMPO: stageBpm }
    });
    stageWriter.append(flag, { opcode: 'sensing_resettimer' });
    stageWriter.append(flag, {
        opcode: 'event_broadcast',
        rawInputs: { BROADCAST_INPUT: [1, [11, BROADCAST_NAME, BROADCAST_ID]] }
    });

    const volumes = volumeTable(layers);

    const activeLayers = [];
    for (let l = 0; l < layers; l++) {
        if (allLanes.some(entry => entry.layer === l)) activeLayers.push(l);
    }

    const buildCompactSprites = () => activeLayers.map((l, layerIndex) => {
        const lanes = allLanes.filter(entry => entry.layer === l).map(entry => entry.notes);
        const volume = volumes[l];
        const name = activeLayers.length === 1 ? 'Player' : `Player ${layerIndex + 1} (${volume}%)`;
        return buildCompactSprite(name, volume, lanes, opts, secToBeats);
    });


    const buildExpandedSprites = () => {
        const built = [];
        const groups = new Map();
        for (const n of rawNotes) {
            const key = n.isDrum ? 'DRUM' : `inst_${instrumentForProgram(n.program)}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(n);
        }
        const groupList = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);

        const totalGroupNotes = groupList.reduce((s, g) => s + g[1].length, 0);
        let remainingBudget = opts.maxVoices;
        const groupBudgets = groupList.map(([key, g], idx) => {
            if (idx === groupList.length - 1) return Math.max(1, remainingBudget);
            let b = Math.max(1, Math.round(opts.maxVoices * g.length / totalGroupNotes));
            b = Math.min(b, Math.max(1, remainingBudget - (groupList.length - 1 - idx)));
            remainingBudget -= b;
            return b;
        });
        let spriteIndex = 0;
        for (let gi = 0; gi < groupList.length; gi++) {
            const [key, groupNotes] = groupList[gi];
            const chosenLanes = allocateLanes(groupNotes, opts.overlapTolerance, groupBudgets[gi]);
            const writer = new BlockWriter();
            const instVal = key === 'DRUM' ? null : instrumentForProgram(groupNotes[0].program);
            const programVal = key === 'DRUM' ? null : groupNotes[0].program;
            let laneCount = 0;

            chosenLanes.forEach((lane, laneIndex) => {
                const steps = laneToSteps(lane, secToBeatAbs, secToBeats);
                const items = compressPhrases(steps, 12, 64, opts.phraseTolerance);
                const baseVar = writer.defineVar(`base${laneIndex}`, 0);
                const x = 40 + (laneIndex % 5) * 480;
                const y = 40 + Math.floor(laneIndex / 5) * 900;
                const hat = writer.addHat('event_whenbroadcastreceived', x, y, {
                    BROADCAST_OPTION: [BROADCAST_NAME, BROADCAST_ID]
                });

                if (instVal !== null) {
                    if (opts.useMidiBlocks) {
                        writer.append(hat, { opcode: 'midiSetInstrument', numInputs: { INSTRUMENT: programVal + 1 } });
                    } else {
                        writer.append(hat, {
                            opcode: 'music_setInstrument',
                            menuInputs: {
                                INSTRUMENT: { opcode: 'music_menu_INSTRUMENT', field: 'INSTRUMENT', value: instVal }
                            }
                        });
                    }
                }
                emitPhraseItems(writer, hat, items, opts, true, baseVar, secPerBeat, undefined);
                laneCount++;
            });

            const label = key === 'DRUM' ? 'Drums' : `Inst ${instVal}`;
            spriteIndex++;
            built.push({
                name: groupList.length === 1 ? 'Player' : `${label} ${spriteIndex}`,
                volume: 100,
                blocks: writer.blocks,
                variables: writer.variables,
                laneCount
            });
        }
        return built;
    };


    const MAX_EXPANDED_BLOCKS = 16000;
    let sprites = [];
    let compact = opts.compact === true;
    if (opts.compact === true) {
        sprites = buildCompactSprites();
    } else {
        sprites = buildExpandedSprites();
        const expandedBlocks = sprites.reduce((s, sp) => s + Object.keys(sp.blocks).length, 0);
        if (expandedBlocks > MAX_EXPANDED_BLOCKS) {
            sprites = buildCompactSprites();
            compact = true;
            warnings.push(`Expanded project would need ${expandedBlocks} blocks; using compact list-driven mode so it opens reliably.`);
        } else if (sprites.length > 1) {
            warnings.push(`Expanded mode: ${sprites.length} sprites (one per instrument), instrument set once per script, repeated phrases compressed with "repeat N".`);
        }
    }

    const stats = {
        tracks: midi.trackCount,
        format: midi.format,
        notes: rawNotes.length,
        melodicNotes: rawNotes.filter(n => !n.isDrum).length,
        drumNotes: rawNotes.filter(n => n.isDrum).length,
        maxPolyphony: computeMaxPolyphony(rawNotes),
        voices: allLanes.length,
        velocityLayers: activeLayers.length,
        volumes: activeLayers.map(l => volumes[l]),
        compact,
        stageBpm,
        durationSec: midi.durationSec,
        initialBpm,
        warnings
    };

    return { stageBlocks: stageWriter.blocks, sprites, stats };
}

module.exports = { convertMidiToBlocks, extractNotes, computeMaxPolyphony, allocateLanes, BROADCAST_NAME, BROADCAST_ID };
