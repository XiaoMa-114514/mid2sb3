# **MID2SB3**


## **前言**
你们会羡慕B站之类的各个平台上，有人用Scratch复原各种音乐但不开源吗？

你会渴望也制作这些音乐作品吗？

这个脚本会帮助你的！让你便捷低成本地制作一个和他们一样的Scratch音乐还原作品！

相信你会喜欢它的！


## **项目简介**
本项目由Node.js编写，将MIDI(.mid)音频转为等价Scratch 3.0(.sb3)音乐扩展积木


## **环境要求**
- Node >= 20

```
npm install
```

## **使用命令**

### 基础命令
```
node src/cli.js <mid输入路径> [sb3输出路径]
```

### 参数设置
```
选项：
-o, --output <文件>        输出 .sb3 路径
--max-voices <n>          最大同时发声通道数，1-24
--velocity-layers <n>     力度动态层数，1-4
--overlap-tolerance <秒>  允许声音重叠的秒数
--min-note-sec <秒>       最小音符长度（秒）
--pitch-bend              通过最近的半音近似弯音效果
--midi-blocks             使用隐藏的GM MIDI兼容积木，而非可见的乐器菜单
--compact                 强制使用列表驱动的紧凑模式
--expanded                强制使用每个音符一个积木的展开模式
--phrase-tolerance <拍>   乐句匹配容差（拍）
-q, --quiet                  隐藏摘要
-h, --help                   显示帮助

示例:
  node src/cli.js song.mid
  node src/cli.js song.mid -o song.sb3 --velocity-layers 4
  node src/cli.js song.mid --max-voices 16 --pitch-bend
`;
```

## **开发者**
- 诺言Promise `3813537005`


## **交流群**
- **02engine反编译器交流群(技术交流群)** `1127725092`