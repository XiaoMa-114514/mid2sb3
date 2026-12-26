'use strict';

const assert = require('assert');
const zlib = require('zlib');
const crypto = require('crypto');
const { parseMidi } = require('../src/midi');
const { convertBuffer } = require('../src/index');
const { instrumentForProgram, drumForNote } = require('../src/mappings');
const { validateProject } = require('../src/sb3');

function vlq (value) {
    const bytes = [value & 0x7f];
    value >>= 7;
    while (value > 0) {
        bytes.unshift((value & 0x7f) | 0x80);
        value >>= 7;
    }
    return Buffer.from(bytes);
}

function track (events) {
    
    events.sort((a, b) => a.tick - b.tick);
    const chunks = [];
    let prev = 0;
    for (const ev of events) {
        chunks.push(vlq(ev.tick - prev), ev.data);
        prev = ev.tick;
    }
    const body = Buffer.concat(chunks);
    const header = Buffer.alloc(8);
    header.write('MTrk', 0, 'ascii');
    header.writeUInt32BE(body.length, 4);
    return Buffer.concat([header, body]);
}

function meta (type, data) {
    return Buffer.concat([Buffer.from([0xff, type]), vlq(data.length), data]);
}

function nameEvent (tick, text) {
    return { tick, data: meta(0x03, Buffer.from(text, 'ascii')) };
}

function tempoEvent (tick, usPerQuarter) {
    const d = Buffer.from([
        (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff
    ]);
    return { tick, data: meta(0x51, d) };
}

function eot (tick) {
    return { tick, data: meta(0x2f, Buffer.alloc(0)) };
}

function chEvent (tick, status, d1, d2) {
    const twoByte = (status & 0xf0) !== 0xc0 && (status & 0xf0) !== 0xd0;
    return {
        tick,
        data: twoByte ? Buffer.from([status, d1, d2 === undefined ? 0 : d2]) : Buffer.from([status, d1])
    };
}

function midiFile (format, division, tracks) {
    const header = Buffer.alloc(14);
    header.write('MThd', 0, 'ascii');
    header.writeUInt32BE(6, 4);
    header.writeUInt16BE(format, 8);
    header.writeUInt16BE(tracks.length, 10);
    header.writeUInt16BE(division, 12);
    return Buffer.concat([header, ...tracks]);
}

function makeTestMidi () {
    const conductor = track([
        nameEvent(0, 'Conductor'),
        tempoEvent(0, 500000), 
        tempoEvent(960, 400000), 
        eot(1920)
    ]);
    const piano = track([
        nameEvent(0, 'Piano'),
        chEvent(0, 0xc0, 0), 
        chEvent(0, 0x90, 60, 100),
        chEvent(0, 0x90, 64, 100),
        chEvent(0, 0x90, 67, 100),
        chEvent(480, 0x80, 60),
        chEvent(480, 0x80, 64),
        chEvent(480, 0x80, 67),
        chEvent(480, 0x90, 72, 80),
        chEvent(480, 0xb0, 64, 127), 
        chEvent(960, 0x90, 74, 60),
        chEvent(1100, 0x80, 74), 
        chEvent(1440, 0xb0, 64, 0), 
        chEvent(1440, 0x80, 72),
        eot(1920)
    ]);
    const bass = track([
        nameEvent(0, 'Bass'),
        chEvent(0, 0xc1, 32), 
        chEvent(0, 0x91, 36, 70),
        chEvent(960, 0x81, 36),
        chEvent(960, 0x91, 43, 70),
        chEvent(1920, 0x81, 43),
        eot(1920)
    ]);
    const drums = track([
        nameEvent(0, 'Drums'),
        chEvent(0, 0x99, 36, 90), 
        chEvent(0, 0x99, 42, 80), 
        chEvent(240, 0x99, 42, 50),
        chEvent(480, 0x99, 38, 95), 
        chEvent(480, 0x99, 42, 80),
        chEvent(720, 0x99, 42, 50),
        eot(1920)
    ]);
    return midiFile(1, 480, [conductor, piano, bass, drums]);
}

function readZipEntries (buf) {
    assert.strictEqual(buf.readUInt32LE(0), 0x04034b50, 'Missing local file header');
    const eocdOffset = buf.length - 22;
    assert.strictEqual(buf.readUInt32LE(eocdOffset), 0x06054b50, 'Missing EOCD');
    const count = buf.readUInt16LE(eocdOffset + 10);
    let offset = 0;
    const entries = {};
    for (let i = 0; i < count; i++) {
        assert.strictEqual(buf.readUInt32LE(offset), 0x04034b50);
        const method = buf.readUInt16LE(offset + 8);
        const compSize = buf.readUInt32LE(offset + 18);
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const name = buf.toString('utf8', offset + 30, offset + 30 + nameLen);
        const dataStart = offset + 30 + nameLen + extraLen;
        const comp = buf.subarray(dataStart, dataStart + compSize);
        assert.strictEqual(method, 8, 'Expected deflate compression');
        const raw = zlib.inflateRawSync(comp);
        entries[name] = raw;
        offset = dataStart + compSize;
    }
    return entries;
}

let passed = 0;
function test (name, fn) {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
}

console.log('mid2sb3 tests');

const midiBuf = makeTestMidi();

test('parseMidi reads header, tracks, tempo map and absolute times', () => {
    const midi = parseMidi(midiBuf);
    assert.strictEqual(midi.format, 1);
    assert.strictEqual(midi.trackCount, 4);
    assert.strictEqual(midi.ticksPerQuarter, 480);
    assert.strictEqual(midi.tempoMap.length, 2);
    assert.strictEqual(midi.tempoMap[0].bpm, 120);
    assert.strictEqual(midi.tempoMap[1].bpm, 150);
    assert.ok(Math.abs(midi.tickToSec(960) - 1.0) < 1e-9);
    assert.ok(Math.abs(midi.tickToSec(1920) - 1.8) < 1e-9);
    assert.strictEqual(midi.tracks[1].name, 'Piano');
});

test('GM instrument & drum mappings match Scratch 3', () => {
    assert.strictEqual(instrumentForProgram(0), 1);
    assert.strictEqual(instrumentForProgram(32), 6);
    assert.strictEqual(instrumentForProgram(80), 20);
    assert.strictEqual(instrumentForProgram(127), 21);
    assert.strictEqual(drumForNote(36), 2); 
    assert.strictEqual(drumForNote(38), 1); 
    assert.strictEqual(drumForNote(42), 6); 
});

test('convertBuffer produces a valid .sb3 project with accurate notes', () => {
    const { sb3, midi, converted } = convertBuffer(midiBuf, { velocityLayers: 4 });
    const entries = readZipEntries(sb3);
    assert.ok(entries['project.json'], 'Missing project.json');
    const project = JSON.parse(entries['project.json'].toString('utf8'));
    assert.ok(validateProject(project, Object.keys(entries)));

    assert.deepStrictEqual(project.extensions, ['music']);
    assert.strictEqual(project.targets[0].isStage, true);
    assert.strictEqual(project.targets[0].tempo, 120);
    assert.strictEqual(project.meta.semver, '3.0.0');

    for (const [name, data] of Object.entries(entries)) {
        if (name === 'project.json') continue;
        assert.strictEqual(crypto.createHash('md5').update(data).digest('hex') + '.svg', name);
    }

    const s = converted.stats;
    assert.strictEqual(s.melodicNotes, 7); 
    assert.strictEqual(s.drumNotes, 6);
    assert.strictEqual(s.notes, 13);
    assert.ok(Math.abs(s.durationSec - 1.8) < 1e-9);
    assert.ok(s.maxPolyphony >= 3);

    
    const { extractNotes } = require('../src/converter');
    const notes = extractNotes(midi, { minNoteSec: 0.02, pitchBend: false });
    const n74 = notes.find(n => !n.isDrum && n.pitch === 74);
    assert.ok(n74, 'Missing sustained note 74');
    assert.ok(Math.abs(n74.endSec - midi.tickToSec(1440)) < 1e-9, 'Sustain pedal not applied');

    
    const opcodes = new Set();
    for (const target of project.targets) {
        for (const block of Object.values(target.blocks)) {
            if (!Array.isArray(block)) opcodes.add(block.opcode);
        }
    }
    assert.ok(opcodes.has('music_playNoteForBeats'));
    assert.ok(opcodes.has('music_playDrumForBeats'));
    assert.ok(opcodes.has('music_setInstrument'));
    assert.ok(opcodes.has('music_menu_INSTRUMENT'));
    assert.ok(opcodes.has('music_menu_DRUM'));
    assert.ok(opcodes.has('control_wait_until'));
    assert.ok(opcodes.has('sensing_timer'));
    assert.ok(opcodes.has('sensing_resettimer'));
    assert.ok(opcodes.has('music_setTempo'));
    assert.ok(opcodes.has('event_broadcast'));
    assert.ok(opcodes.has('event_whenbroadcastreceived'));
});

// 解释展开模式的积木链，模拟全局计时器与各声部变量，重建每个音符的绝对时间。
function reconstructExpanded (converted) {
    const emitted = [];
    const secPerBeat = 60 / converted.stats.stageBpm;
    for (const sprite of converted.sprites) {
        const blocks = sprite.blocks;
        const hats = Object.values(blocks).filter(b => !Array.isArray(b) && b.opcode === 'event_whenbroadcastreceived');
        const initVars = {};
        for (const [id, entry] of Object.entries(sprite.variables || {})) initVars[id] = Number(entry[1]);
        for (const hat of hats) {
            const hatId = hat.id || Object.keys(blocks).find(k => blocks[k] === hat);
            const vars = Object.assign({}, initVars);
            function runChain (startId, guard) {
                let clock = 0;
                let id = startId;
                while (id && guard++ < 100000) {
                    const b = blocks[id];
                    if (!b || Array.isArray(b)) break;
                    if (b.opcode === 'control_wait_until') {
                        const gt = blocks[b.inputs.CONDITION[1]];
                        assert.strictEqual(gt.opcode, 'operator_gt');
                        assert.strictEqual(blocks[gt.inputs.OPERAND1[1]].opcode, 'sensing_timer');
                        const target = resolveNumber(gt.inputs.OPERAND2, vars, blocks);
                        clock = target;
                    } else if (b.opcode === 'data_setvariableto') {
                        vars[b.fields.VARIABLE[1]] = resolveNumber(b.inputs.VALUE, vars, blocks);
                    } else if (b.opcode === 'data_changevariableby') {
                        vars[b.fields.VARIABLE[1]] += resolveNumber(b.inputs.VALUE, vars, blocks);
                    } else if (b.opcode === 'control_repeat') {
                        const times = Number(b.inputs.TIMES[1][1]);
                        const sub = b.inputs.SUBSTACK[1];
                        assert.ok(sub && blocks[sub], 'control_repeat must have a SUBSTACK');
                        for (let r = 0; r < times; r++) runChain(sub, guard);
                    } else if (b.opcode === 'music_playNoteForBeats' || b.opcode === 'music_playDrumForBeats' ||
                               b.opcode === 'midiPlayDrumForBeats') {
                        const beats = Number(b.inputs.BEATS[1][1]);
                        const durSec = beats * secPerBeat;
                        if (b.opcode === 'music_playNoteForBeats') {
                            emitted.push({
                                isDrum: false,
                                pitch: Number(b.inputs.NOTE[1][1]),
                                startSec: clock,
                                endSec: clock + durSec
                            });
                        } else {
                            emitted.push({ isDrum: true, startSec: clock });
                        }
                        clock += durSec;
                    }
                    id = b.next;
                }
            }
            runChain(hat.next, 0);
        }
    }
    return emitted;
}

function resolveNumber (desc, vars, blocks) {
    if (desc[0] === 1 || desc[0] === 4) return Number(desc[1][1]);
    const b = blocks[desc[1]];
    if (b.opcode === 'data_variable') return vars[b.fields.VARIABLE[1]] || 0;
    if (b.opcode === 'operator_add') {
        return resolveNumber(b.inputs.NUM1, vars, blocks) + resolveNumber(b.inputs.NUM2, vars, blocks);
    }
    throw new Error(`Unexpected operand opcode ${b.opcode}`);
}

test('reconstructed note timing and pitches match the source MIDI', () => {
    const { midi, converted } = convertBuffer(midiBuf);
    const { extractNotes } = require('../src/converter');
    const source = extractNotes(midi, { minNoteSec: 0.02, pitchBend: false });
    const emitted = reconstructExpanded(converted);
    const srcMelodic = source.filter(n => !n.isDrum).sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);
    const outMelodic = emitted.filter(n => !n.isDrum).sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);
    assert.strictEqual(outMelodic.length, srcMelodic.length);
    for (let i = 0; i < srcMelodic.length; i++) {
        assert.strictEqual(outMelodic[i].pitch, srcMelodic[i].pitch, `Pitch mismatch at ${i}`);
        assert.ok(Math.abs(outMelodic[i].startSec - srcMelodic[i].startSec) < 0.002, `Start time mismatch at ${i}`);
        assert.ok(Math.abs(outMelodic[i].endSec - srcMelodic[i].endSec) < 0.002, `End time mismatch at ${i}`);
    }
});

test('--midi-blocks and --velocity-layers 1 modes', () => {
    const { sb3, converted } = convertBuffer(midiBuf, { useMidiBlocks: true, velocityLayers: 1 });
    const entries = readZipEntries(sb3);
    const project = JSON.parse(entries['project.json'].toString('utf8'));
    assert.ok(validateProject(project, Object.keys(entries)));
    assert.ok(converted.sprites.length >= 1);
    assert.ok(converted.sprites.every(s => s.volume === 100));
    const opcodes = new Set();
    for (const target of project.targets) {
        for (const block of Object.values(target.blocks)) {
            if (!Array.isArray(block)) opcodes.add(block.opcode);
        }
    }
    assert.ok(opcodes.has('midiSetInstrument'));
    assert.ok(opcodes.has('midiPlayDrumForBeats'));
});

test('format 0 MIDI and running status', () => {
    
    const data = Buffer.from([
        0x90, 60, 100,
        60, 0, 
        60, 90,
        60, 0
    ]);
    const f0 = midiFile(0, 480, [track([
        nameEvent(0, 'Single'),
        tempoEvent(0, 500000),
        { tick: 0, data },
        eot(960)
    ])]);
    const { midi, converted } = convertBuffer(f0, { velocityLayers: 1 });
    assert.strictEqual(converted.stats.melodicNotes, 2);
    assert.strictEqual(midi.format, 0);
});

test('empty MIDI is rejected cleanly', () => {
    const empty = midiFile(0, 480, [track([nameEvent(0, 'Empty'), eot(0)])]);
    assert.throws(() => convertBuffer(empty), /no playable notes/);
});

test('compact list-driven mode reproduces all notes with few blocks', () => {
    const { sb3, converted } = convertBuffer(midiBuf, { compact: true });
    const entries = readZipEntries(sb3);
    const project = JSON.parse(entries['project.json'].toString('utf8'));
    assert.ok(validateProject(project, Object.keys(entries)));
    assert.strictEqual(converted.stats.compact, true);
    assert.ok(Object.keys(project.targets[1].lists).length >= 4);
    assert.ok(Object.keys(project.targets[1].variables).length >= 1);
    const blockCount = project.targets.reduce((s, t) => s + Object.keys(t.blocks).length, 0);
    assert.ok(blockCount < 400, `compact mode should use few blocks, got ${blockCount}`);
    
    let notes = 0;
    let drums = 0;
    for (const target of project.targets.slice(1)) {
        const lists = target.lists;
        let lanes = 0;
        for (const key of Object.keys(lists)) if (key.startsWith('l_at')) lanes++;
        for (let i = 0; i < lanes; i++) {
            const at = lists['l_at' + i][1];
            let prev = -1;
            for (const t of at) {
                assert.ok(Number(t) >= prev, 'compact absolute times must be non-decreasing');
                prev = Number(t);
            }
            const inst = lists['l_inst' + i][1];
            for (const v of inst) {
                if (Number(v) === 0) drums++;
                else if (Number(v) > 0) notes++;
            }
        }
        assert.ok(Object.values(target.blocks).some(b => !Array.isArray(b) && b.opcode === 'control_wait_until'),
            'compact lanes must gate on the global timer');
    }
    assert.strictEqual(notes, converted.stats.melodicNotes);
    assert.strictEqual(drums, converted.stats.drumNotes);
});

test('expanded mode block graph executes every note via SUBSTACK and repeat', () => {
    
    const phrase = [];
    for (let i = 0; i < 4; i++) {
        phrase.push(chEvent(i * 480, 0x90, 60 + i, 90));
        phrase.push(chEvent(i * 480 + 240, 0x80, 60 + i));
    }
    const repeated = [];
    for (let rep = 0; rep < 3; rep++) {
        for (const ev of phrase) {
            repeated.push({ tick: ev.tick + rep * 4 * 480, data: ev.data });
        }
    }
    const eotTick = 3 * 4 * 480 + 480;
    const midi = midiFile(0, 480, [track([
        nameEvent(0, 'Repeat'),
        tempoEvent(0, 500000),
        ...repeated,
        eot(eotTick)
    ])]);
    const { sb3, converted } = convertBuffer(midi, { compact: false });
    const entries = readZipEntries(sb3);
    const project = JSON.parse(entries['project.json'].toString('utf8'));
    assert.ok(validateProject(project, Object.keys(entries)));
    assert.strictEqual(converted.stats.compact, false);
    assert.strictEqual(converted.stats.melodicNotes, 12);

    const blocks = project.targets[1].blocks;
    assert.ok(Object.values(blocks).some(b => !Array.isArray(b) && b.opcode === 'control_repeat'),
        'expected a control_repeat block for the repeated phrase');

    
    function runChain (chainId) {
        let count = 0;
        let id = chainId;
        let guard = 0;
        while (id && guard++ < 100000) {
            const b = blocks[id];
            if (!b || Array.isArray(b)) break;
            if (b.opcode === 'music_playNoteForBeats' || b.opcode === 'music_playDrumForBeats') count++;
            if (b.opcode === 'control_repeat') {
                const times = Number((b.inputs.TIMES && b.inputs.TIMES[1] && b.inputs.TIMES[1][1]) || 0);
                const sub = b.inputs.SUBSTACK && b.inputs.SUBSTACK[1];
                assert.ok(sub && blocks[sub], 'control_repeat must have its body in SUBSTACK');
                count += times * runChain(sub);
            } else if (b.inputs && b.inputs.SUBSTACK) {
                count += runChain(b.inputs.SUBSTACK[1]);
            }
            id = b.next;
        }
        return count;
    }
    let total = 0;
    for (const b of Object.values(blocks)) {
        if (!Array.isArray(b) && b.topLevel && b.opcode === 'event_whenbroadcastreceived') {
            total += runChain(b.next);
        }
    }
    assert.strictEqual(total, 12, 'expanded block graph should play all 12 notes');
});

test('long multi-track song stays in sync in expanded and compact modes', () => {
    const buf = require('fs').readFileSync(require('path').join(__dirname, '..', 'beautiful world.mid'));
    const { extractNotes } = require('../src/converter');
    for (const compact of [false, true]) {
        const { midi, converted } = convertBuffer(buf, { compact, velocityLayers: 1 });
        const source = extractNotes(midi, { minNoteSec: 0.02, pitchBend: false })
            .filter(n => !n.isDrum);
        const emitted = compact ? [] : reconstructExpanded(converted).filter(n => !n.isDrum);
        if (compact) {
            for (const target of converted.sprites) {
                const lists = target.lists;
                const lanes = Object.keys(lists).filter(k => k.startsWith('l_at')).map(k => k.slice(4));
                for (const i of lanes) {
                    const at = lists['l_at' + i][1];
                    const note = lists['l_note' + i][1];
                    const inst = lists['l_inst' + i][1];
                    for (let j = 0; j < at.length; j++) {
                        if (inst[j] !== '-1') emitted.push({ pitch: Number(note[j]), startSec: Number(at[j]) });
                    }
                }
            }
        }
        assert.strictEqual(emitted.length, source.length, `${compact ? 'compact' : 'expanded'} note count`);
        const remaining = source.slice();
        let maxDiff = 0;
        for (const e of emitted) {
            let best = -1;
            let bestDiff = Infinity;
            for (let j = 0; j < remaining.length; j++) {
                if (remaining[j].pitch !== e.pitch) continue;
                const d = Math.abs(remaining[j].startSec - e.startSec);
                if (d < bestDiff) { bestDiff = d; best = j; }
            }
            assert.ok(best !== -1 && bestDiff < 0.005,
                `${compact ? 'compact' : 'expanded'} unmatched note ${e.pitch}@${e.startSec}`);
            maxDiff = Math.max(maxDiff, bestDiff);
            remaining.splice(best, 1);
        }
        assert.strictEqual(remaining.length, 0);
        assert.ok(maxDiff < 0.005, `${compact ? 'compact' : 'expanded'} max start drift ${maxDiff}s`);
    }
});

console.log(`\n${passed} tests passed.`);
