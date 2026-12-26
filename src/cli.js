#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { convertFile } = require('./index');

const HELP = `
把标准 MIDI 文件(.mid)转换成Scratch 3.0项目(.sb3)，
使用的是 Scratch 官方音乐(Music)扩展积木来还原音符。

Usage:
  node src/cli.js <mid输入路径> [sb3输出路径]

选项：
-o, --output <文件>        输出 .sb3 路径
--max-voices <n>          最大同时发声通道数，1-24
--velocity-layers <n>     力度动态层数，1-4
--overlap-tolerance <秒>  允许声音重叠的秒数
--min-note-sec <秒>       最小音符长度（秒）
--pitch-bend              通过最近的半音近似弯音效果
--midi-blocks             使用隐藏的GM MIDI兼容积木，而非可见的乐器积木
--compact                 强制使用列表驱动的紧凑模式
--expanded                强制使用每个音符一个积木的展开模式
--phrase-tolerance <拍>   乐句匹配容差（拍）
-q, --quiet                  隐藏摘要输出
-h, --help                   显示帮助

示例:
  node src/cli.js song.mid
  node src/cli.js song.mid -o song.sb3 --velocity-layers 4
  node src/cli.js song.mid --max-voices 16 --pitch-bend
`;

function parseArgs (argv) {
    const args = { positional: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const next = () => {
            if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
            return argv[++i];
        };
        if (a === '-h' || a === '--help') args.help = true;
        else if (a === '-o' || a === '--output') args.output = next();
        else if (a === '--max-voices') args.maxVoices = Number(next());
        else if (a === '--velocity-layers') args.velocityLayers = Number(next());
        else if (a === '--overlap-tolerance') args.overlapTolerance = Number(next());
        else if (a === '--min-note-sec') args.minNoteSec = Number(next());
        else if (a === '--pitch-bend') args.pitchBend = true;
        else if (a === '--midi-blocks') args.useMidiBlocks = true;
        else if (a === '--compact') args.compact = true;
        else if (a === '--expanded') args.compact = false;
        else if (a === '--phrase-tolerance') args.phraseTolerance = Number(next());
        else if (a === '-q' || a === '--quiet') args.quiet = true;
        else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
        else args.positional.push(a);
    }
    return args;
}

function main () {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`Error: ${err.message}\n${HELP}`);
        process.exitCode = 1;
        return;
    }
    if (args.help || args.positional.length === 0) {
        process.stdout.write(HELP);
        process.exitCode = args.help ? 0 : 1;
        return;
    }
    if (args.positional.length > 1) {
        console.error('错误：仅支持一个输入 .mid 文件。\n' + HELP);
        process.exitCode = 1;
        return;
    }
    const input = path.resolve(args.positional[0]);
    if (!fs.existsSync(input)) {
        console.error(`错误：找不到输入文件：${input}`);
        process.exitCode = 1;
        return;
    }
    const opts = {};
    for (const key of ['maxVoices', 'velocityLayers', 'overlapTolerance', 'minNoteSec', 'phraseTolerance']) {
        if (args[key] !== undefined) {
            if (!isFinite(args[key])) {
                console.error(`Error: ${key} must be a number`);
                process.exitCode = 1;
                return;
            }
            opts[key] = args[key];
        }
    }
    if (args.pitchBend) opts.pitchBend = true;
    if (args.useMidiBlocks) opts.useMidiBlocks = true;
    if (args.compact !== undefined) opts.compact = args.compact;
    if (args.phraseTolerance !== undefined) opts.phraseTolerance = args.phraseTolerance;

    try {
        convertFile(input, args.output ? path.resolve(args.output) : undefined, opts);
        if (!args.quiet) console.log('OK');
    } catch (err) {
        console.error(`Error: ${err.message}`);
        process.exitCode = 1;
    }
}

if (require.main === module) main();

module.exports = { main, parseArgs, HELP };
