'use strict';



const SMPTE_FRAME_RATES = {
    24: 24,
    25: 25,
    29: 29.97,
    30: 30
};

class MidiError extends Error {
    constructor (message) {
        super(message);
        this.name = 'MidiError';
    }
}

function readUInt16BE (buf, offset) {
    return (buf[offset] << 8) | buf[offset + 1];
}

function readUInt32BE (buf, offset) {
    return ((buf[offset] << 24) >>> 0) + (buf[offset + 1] << 16) + (buf[offset + 2] << 8) + buf[offset + 3];
}

function readVLQ (buf, offset) {
    let value = 0;
    let byte;
    let count = 0;
    do {
        if (offset + count >= buf.length) {
            throw new MidiError('Unexpected end of file while reading variable-length quantity');
        }
        byte = buf[offset + count];
        value = (value << 7) | (byte & 0x7f);
        count++;
        if (count > 4) {
            throw new MidiError('Variable-length quantity too large');
        }
    } while (byte & 0x80);
    return { value, size: count };
}

function decodeText (bytes) {
    const utf8 = Buffer.from(bytes).toString('utf8');
    if (utf8.indexOf('�') === -1) return utf8;
    return Buffer.from(bytes).toString('latin1');
}

/**
 * 
 * @param {Buffer} buffer
 * @returns {object} 
 */
function parseMidi (buffer) {
    if (!Buffer.isBuffer(buffer)) {
        throw new MidiError('Input must be a Buffer');
    }
    if (buffer.length < 14 || buffer.toString('ascii', 0, 4) !== 'MThd') {
        throw new MidiError('Not a Standard MIDI File (missing MThd header)');
    }
    const headerLength = readUInt32BE(buffer, 4);
    if (headerLength < 6) {
        throw new MidiError('Invalid MThd header length');
    }
    const format = readUInt16BE(buffer, 8);
    const trackCount = readUInt16BE(buffer, 10);
    const division = readUInt16BE(buffer, 12);

    let ticksPerQuarter = 480;
    let smpte = null;
    if (division & 0x8000) {
        const fpsCode = -((division >> 8) & 0xff);
        const ticksPerFrame = division & 0xff;
        const fps = SMPTE_FRAME_RATES[fpsCode] || fpsCode;
        smpte = { fps, ticksPerFrame };
    } else {
        ticksPerQuarter = division || 480;
    }

    let offset = 8 + headerLength;
    const tracks = [];
    let maxTick = 0;

    for (let t = 0; t < trackCount; t++) {
        if (offset + 8 > buffer.length) {
            throw new MidiError(`Unexpected end of file at track ${t}`);
        }
        if (buffer.toString('ascii', offset, offset + 4) !== 'MTrk') {
            throw new MidiError(`Expected MTrk chunk at track ${t}, offset ${offset}`);
        }
        const trackLength = readUInt32BE(buffer, offset + 4);
        const start = offset + 8;
        const end = start + trackLength;
        if (end > buffer.length) {
            throw new MidiError(`Track ${t} extends beyond end of file`);
        }

        const events = [];
        let tick = 0;
        let pos = start;
        let runningStatus = null;

        while (pos < end) {
            const vlq = readVLQ(buffer, pos);
            tick += vlq.value;
            pos += vlq.size;
            if (pos >= end) {
                throw new MidiError(`Truncated event in track ${t}`);
            }

            let status = buffer[pos];
            if (status < 0x80) {
                if (runningStatus === null) {
                    throw new MidiError(`Running status without prior status byte in track ${t}`);
                }
                status = runningStatus;
            } else {
                pos++;
                if (status < 0xf0) {
                    runningStatus = status;
                } else if (status === 0xf0 || status === 0xf7) {
                    runningStatus = null;
                }
            }

            let event = null;

            if (status === 0xff) {
                if (pos >= end) {
                    throw new MidiError(`Truncated meta event in track ${t}`);
                }
                const metaType = buffer[pos++];
                const len = readVLQ(buffer, pos);
                pos += len.size;
                const data = buffer.subarray(pos, pos + len.value);
                pos += len.value;
                event = { type: 'meta', metaType, data, tick };
                if (metaType === 0x03) {
                    event.text = decodeText(data);
                } else if (metaType === 0x51 && data.length >= 3) {
                    event.usPerQuarter = (data[0] << 16) | (data[1] << 8) | data[2];
                } else if (metaType === 0x58 && data.length >= 2) {
                    event.numerator = data[0];
                    event.denominator = Math.pow(2, data[1]);
                }
            } else if (status === 0xf0 || status === 0xf7) {
                const len = readVLQ(buffer, pos);
                pos += len.size;
                pos += len.value;
                event = { type: 'sysex', status, tick };
            } else {
                const command = status & 0xf0;
                const channel = status & 0x0f;
                let data1;
                let data2;
                if (command === 0xc0 || command === 0xd0) {
                    if (pos >= end) throw new MidiError(`Truncated channel event in track ${t}`);
                    data1 = buffer[pos++];
                    data2 = null;
                } else {
                    if (pos + 2 > end) throw new MidiError(`Truncated channel event in track ${t}`);
                    data1 = buffer[pos++];
                    data2 = buffer[pos++];
                }
                event = { type: 'channel', command, channel, data1, data2, tick };
            }

            events.push(event);
            if (tick > maxTick) maxTick = tick;
        }

        const nameEvent = events.find(e => e.type === 'meta' && e.metaType === 0x03);
        tracks.push({
            index: t,
            name: nameEvent ? nameEvent.text : `Track ${t + 1}`,
            events
        });
        offset = end;
    }


    const tempoChanges = [];
    for (const track of tracks) {
        for (const ev of track.events) {
            if (ev.type === 'meta' && ev.metaType === 0x51 && ev.usPerQuarter > 0) {
                tempoChanges.push({
                    tick: ev.tick,
                    usPerQuarter: ev.usPerQuarter,
                    bpm: 60000000 / ev.usPerQuarter
                });
            }
        }
    }
    tempoChanges.sort((a, b) => a.tick - b.tick);


    const tempoMap = [];
    for (const tc of tempoChanges) {
        if (tempoMap.length && tempoMap[tempoMap.length - 1].tick === tc.tick) {
            tempoMap[tempoMap.length - 1] = tc;
        } else {
            tempoMap.push(tc);
        }
    }
    if (tempoMap.length === 0) {
        tempoMap.push({ tick: 0, usPerQuarter: 500000, bpm: 120 });
    }

    function tickToSec (tick) {
        if (smpte) {
            return tick / (smpte.fps * smpte.ticksPerFrame);
        }
        let sec = 0;
        let prevTick = 0;
        let usPerQuarter = tempoMap[0].usPerQuarter;
        const ticksPerQuarter = division;
        for (const tc of tempoMap) {
            if (tc.tick > tick) break;
            if (tc.tick > prevTick) {
                sec += (tc.tick - prevTick) * (usPerQuarter / 1000000) / ticksPerQuarter;
            }
            prevTick = tc.tick;
            usPerQuarter = tc.usPerQuarter;
        }
        if (tick > prevTick) {
            sec += (tick - prevTick) * (usPerQuarter / 1000000) / ticksPerQuarter;
        }
        return sec;
    }

    const durationSec = tickToSec(maxTick);

    return {
        format,
        trackCount,
        division,
        ticksPerQuarter,
        smpte,
        tracks,
        tempoMap,
        durationSec,
        tickToSec
    };
}

module.exports = { parseMidi, MidiError };
