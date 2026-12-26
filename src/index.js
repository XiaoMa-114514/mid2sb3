'use strict';

const fs = require('fs');
const { parseMidi } = require('./midi');
const { convertMidiToBlocks } = require('./converter');
const { createSb3 } = require('./sb3');

/**
 * 
 * @param {Buffer} midiBuffer
 * @param {object} options
 * @returns {{sb3: Buffer, midi: object, converted: object}}
 */
function convertBuffer (midiBuffer, options) {
    const opts = options || {};
    const midi = parseMidi(midiBuffer);
    const converted = convertMidiToBlocks(midi, opts);
    const sb3 = createSb3(midi, converted);
    return { sb3, midi, converted };
}

/**   
  *@param {string} inputPath
  *@param {string} [outputPath]
  *@param {object} [options]
  *@returns {{outputPath: string, stats: object}}
*/


function convertFile (inputPath, outputPath, options) {
    const opts = Object.assign({}, options, { inputPath });
    const input = fs.readFileSync(inputPath);
    const out = outputPath || inputPath.replace(/\.midi?$/i, '') + '.sb3';
    const { sb3, converted } = convertBuffer(input, opts);
    fs.writeFileSync(out, sb3);
    return { outputPath: out, stats: converted.stats };
}

module.exports = { convertBuffer, convertFile, parseMidi, convertMidiToBlocks, createSb3 };
