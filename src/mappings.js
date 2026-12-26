'use strict';



const INSTRUMENT_NAMES = [
    'Piano', 'Electric Piano', 'Organ', 'Guitar', 'Electric Guitar', 'Bass',
    'Pizzicato', 'Cello', 'Trombone', 'Clarinet', 'Saxophone', 'Flute',
    'Wooden Flute', 'Bassoon', 'Choir', 'Vibraphone', 'Music Box', 'Steel Drum',
    'Marimba', 'Synth Lead', 'Synth Pad'
];

const DRUM_NAMES = [
    'Snare Drum', 'Bass Drum', 'Side Stick', 'Crash Cymbal', 'Open Hi-Hat',
    'Closed Hi-Hat', 'Tambourine', 'Hand Clap', 'Claves', 'Wood Block',
    'Cowbell', 'Triangle', 'Bongo', 'Conga', 'Cabasa', 'Guiro',
    'Vibraslap', 'Cuica'
];


const GM_TO_SCRATCH_INSTRUMENT = [
    // 记录音调
    1, 1, 1, 1, 2, 2, 4, 4, 17, 17, 17, 16, 19, 16, 17, 17,
    3, 3, 3, 3, 3, 3, 3, 3, 4, 4, 5, 5, 5, 5, 5, 5,
    6, 6, 6, 6, 6, 6, 6, 6, 8, 8, 8, 8, 8, 7, 8, 19,
    8, 8, 8, 8, 15, 15, 15, 19, 9, 9, 9, 9, 9, 9, 9, 9,
    11, 11, 11, 11, 14, 14, 14, 10, 12, 12, 13, 13, 13, 13, 12, 12,
    20, 20, 20, 20, 20, 20, 20, 20, 21, 21, 21, 21, 21, 21, 21, 21,
    21, 21, 21, 21, 21, 21, 21, 21, 4, 4, 4, 4, 17, 14, 8, 10,
    17, 17, 18, 19, 1, 1, 1, 1, 21, 21, 21, 21, 21, 21, 21, 21
];


const MIDI_DRUMS = [
    [1, -4], [1, 0], [2, 0], [0, 0], [7, 0], [0, 2], [1, -6, 4], [5, 0],
    [1, -3, 3.2], [5, 0], [1, 0, 3], [4, -8], [1, 4, 3], [1, 7, 2.7], [3, -8],
    [1, 10, 2.7], [4, -2], [3, -11], [4, 2], [6, 0], [3, 0, 3.5], [10, 0],
    [3, -8, 3.5], [16, -6], [4, 2], [12, 2], [12, 0], [13, 0, 0.2],
    [13, 0, 2], [13, -5, 2], [12, 12], [12, 5], [10, 19], [10, 12],
    [14, 0], [14, 0], [17, 12], [17, 5], [15, 0], [15, 0], [8, 0],
    [9, 0], [9, -4], [17, -5], [17, 0], [11, -6, 1], [11, -6, 3]
];

// 鼓谱
const EXTENDED_DRUM_MAP = {
    27: 9, 28: 9, 29: 15, 30: 16, 31: 14, 32: 14, 33: 2, 34: 5,
    82: 9, 83: 9, 84: 15, 85: 16, 86: 14, 87: 14, 88: 2, 89: 5,
    90: 4, 91: 5, 92: 5, 93: 7, 94: 7, 95: 8, 96: 8, 97: 11,
    98: 13, 99: 13, 100: 7, 101: 15, 102: 15, 103: 17, 104: 16,
    105: 16, 106: 3, 107: 10, 108: 6, 109: 6, 110: 12, 111: 12,
    112: 11, 113: 11, 114: 17, 115: 15, 116: 10, 117: 10, 118: 16,
    119: 16
};

function instrumentForProgram (program) {
    return GM_TO_SCRATCH_INSTRUMENT[Math.max(0, Math.min(127, program | 0))];
}

function drumForNote (note) {
    if (note >= 35 && note <= 81) {
        return MIDI_DRUMS[note - 35][0] + 1;
    }
    if (EXTENDED_DRUM_MAP[note]) return EXTENDED_DRUM_MAP[note];
    return 2;
}

const LIMITS = {
    NOTE_MIN: 0,
    NOTE_MAX: 130,
    TEMPO_MIN: 20,
    TEMPO_MAX: 500,
    BEAT_MIN: 0.001,
    BEAT_MAX: 100,
    CONCURRENCY_LIMIT: 30
};

module.exports = {
    INSTRUMENT_NAMES,
    DRUM_NAMES,
    GM_TO_SCRATCH_INSTRUMENT,
    MIDI_DRUMS,
    instrumentForProgram,
    drumForNote,
    LIMITS
};
