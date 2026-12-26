'use strict';

const crypto = require('crypto');
const zlib = require('zlib');
const { BROADCAST_NAME, BROADCAST_ID } = require('./converter');

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32 (buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}


function createZip (entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
        const compressed = zlib.deflateRawSync(raw, { level: 9 });
        const crc = crc32(raw);

        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        nameBuf.copy(local, 30);
        locals.push(local, compressed);

        const central = Buffer.alloc(46 + nameBuf.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        nameBuf.copy(central, 46);
        centrals.push(central);

        offset += local.length + compressed.length;
    }
    const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([...locals, ...centrals, eocd]);
}

function makeAsset (svg) {
    const data = Buffer.from(svg, 'utf8');
    const assetId = crypto.createHash('md5').update(data).digest('hex');
    return {
        assetId,
        md5ext: `${assetId}.svg`,
        data
    };
}

const BACKDROP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="480" height="360" viewBox="0 0 480 360"><rect x="0" y="0" width="480" height="360" fill="#ffffff"/></svg>';

const COSTUME_SVG = '<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="48" height="48" viewBox="0 0 48 48"><circle cx="24" cy="24" r="20" fill="#4c7ef3"/></svg>';

function buildProject (midi, converted, options) {
    const backdrop = makeAsset(BACKDROP_SVG);
    const costume = makeAsset(COSTUME_SVG);

    const backdropCostume = {
        assetId: backdrop.assetId,
        name: 'backdrop1',
        md5ext: backdrop.md5ext,
        dataFormat: 'svg',
        rotationCenterX: 240,
        rotationCenterY: 180
    };
    const spriteCostume = {
        assetId: costume.assetId,
        name: 'note',
        md5ext: costume.md5ext,
        dataFormat: 'svg',
        rotationCenterX: 24,
        rotationCenterY: 24
    };

    const stats = converted.stats;

    const stage = {
        isStage: true,
        name: 'Stage',
        variables: {},
        lists: {},
        broadcasts: { [BROADCAST_ID]: BROADCAST_NAME },
        blocks: converted.stageBlocks,
        comments: {},
        currentCostume: 0,
        costumes: [backdropCostume],
        sounds: [],
        volume: 100,
        layerOrder: 0,
        tempo: stats.stageBpm,
        videoTransparency: 50,
        videoState: 'on',
        textToSpeechLanguage: null
    };

    const sprites = converted.sprites.map((sprite, i) => ({
        isStage: false,
        name: sprite.name,
        variables: sprite.variables || {},
        lists: sprite.lists || {},
        broadcasts: {},
        blocks: sprite.blocks,
        comments: {},
        currentCostume: 0,
        costumes: [Object.assign({}, spriteCostume)],
        sounds: [],
        volume: sprite.volume,
        layerOrder: i + 1,
        visible: true,
        x: 0,
        y: 0,
        size: 100,
        direction: 90,
        draggable: false,
        rotationStyle: 'all around'
    }));

    const project = {
        targets: [stage, ...sprites],
        monitors: [],
        extensions: ['music'],
        meta: {
            semver: '3.0.0',
            vm: '0.2.0',
            agent: 'mid2sb3'
        }
    };

    const assets = [backdrop, costume];
    return { project, assets };
}

const KNOWN_OPCODES = new Set([
    'event_whenflagclicked', 'event_whenbroadcastreceived', 'event_broadcast',
    'music_setTempo', 'music_setInstrument', 'music_playNoteForBeats',
    'music_playDrumForBeats', 'music_restForBeats', 'music_menu_INSTRUMENT',
    'music_menu_DRUM', 'midiSetInstrument', 'midiPlayDrumForBeats',
    'data_setvariableto', 'data_changevariableby', 'data_itemoflist', 'data_variable',
    'control_repeat', 'control_if', 'control_if_else', 'control_wait_until',
    'operator_gt', 'operator_equals', 'operator_add',
    'sensing_timer', 'sensing_resettimer'
]);


function validateProject (project, zipEntryNames) {
    const errors = [];
    if (!Array.isArray(project.targets) || project.targets.length < 1) {
        errors.push('Missing targets');
    }
    const stages = project.targets.filter(t => t.isStage);
    if (stages.length !== 1) errors.push(`Expected exactly 1 stage, found ${stages.length}`);
    if (!Array.isArray(project.extensions) || !project.extensions.includes('music')) {
        errors.push('Extensions does not include "music"');
    }
    const entrySet = new Set(zipEntryNames);

    for (const target of project.targets) {
        for (const costume of target.costumes || []) {
            if (!entrySet.has(costume.md5ext)) {
                errors.push(`Missing asset ${costume.md5ext} for ${target.name}`);
            }
        }
        const blocks = target.blocks || {};
        for (const [id, block] of Object.entries(blocks)) {
            if (Array.isArray(block)) continue;
            if (!KNOWN_OPCODES.has(block.opcode)) {
                errors.push(`Unknown opcode ${block.opcode} in ${target.name}`);
            }
            if (block.next !== null && block.next !== undefined) {
                if (!blocks[block.next]) errors.push(`Dangling next ${block.next} in ${target.name}`);
                else if (blocks[block.next].parent !== id) {
                    errors.push(`Broken next/parent link at ${id} in ${target.name}`);
                }
            }
            if (block.parent !== null && block.parent !== undefined) {
                if (!blocks[block.parent]) errors.push(`Dangling parent ${block.parent} in ${target.name}`);
                else {
                    const parent = blocks[block.parent];
                    const linkedAsNext = parent.next === id;
                    const linkedAsInput = Object.values(parent.inputs || {})
                        .some(inp => Array.isArray(inp) && inp.includes(id));
                    if (!linkedAsNext && !linkedAsInput) {
                        errors.push(`Orphan block ${id} in ${target.name}`);
                    }
                }
            }
            for (const [inputName, desc] of Object.entries(block.inputs || {})) {
                if (!Array.isArray(desc)) continue;
                for (let i = 1; i < desc.length; i++) {
                    if (typeof desc[i] === 'string' && !blocks[desc[i]]) {
                        errors.push(`Missing input block ${desc[i]} for ${inputName} on ${id}`);
                    }
                }
            }
            if (block.topLevel && !('x' in block) && !('y' in block)) {
                errors.push(`Top-level block ${id} lacks coordinates`);
            }
        }
    }
    if (errors.length) {
        throw new Error('Invalid Scratch project:\n  - ' + errors.slice(0, 20).join('\n  - '));
    }
    return true;
}


function createSb3 (midi, converted) {
    const { project, assets } = buildProject(midi, converted);
    const entries = [{ name: 'project.json', data: Buffer.from(JSON.stringify(project), 'utf8') }];
    for (const asset of assets) {
        entries.push({ name: asset.md5ext, data: asset.data });
    }
    validateProject(project, entries.map(e => e.name));
    return createZip(entries);
}

module.exports = { createSb3, buildProject, createZip, validateProject, crc32 };
