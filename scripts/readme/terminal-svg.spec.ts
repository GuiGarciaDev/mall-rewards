import { parseCast, renderSvg, retime, toLines } from './terminal-svg';

const ESC = '\u001b';

describe('parseCast', () => {
  it('reads the header and keeps only the output events', () => {
    const cast = parseCast(
      [
        JSON.stringify({ version: 2, width: 80, height: 10, title: 'Unit', command: 'npm test' }),
        JSON.stringify([0.5, 'o', 'hello\n']),
        JSON.stringify([0.6, 'i', 'typed']),
        '',
        JSON.stringify([1, 'o', 'bye\n']),
      ].join('\n'),
    );

    expect(cast).toEqual({
      header: { version: 2, width: 80, height: 10, title: 'Unit', command: 'npm test' },
      events: [
        [0.5, 'hello\n'],
        [1, 'bye\n'],
      ],
    });
  });
});

describe('toLines', () => {
  it('splits the output into lines that keep the time they started at', () => {
    expect(
      toLines([
        [1, 'a\nb'],
        [2, 'c\n\nd\n'],
      ]),
    ).toEqual([
      { time: 1, spans: [{ text: 'a', style: {} }] },
      { time: 1, spans: [{ text: 'bc', style: {} }] },
      { time: 2, spans: [] },
      { time: 2, spans: [{ text: 'd', style: {} }] },
    ]);
  });

  it('turns SGR sequences into styles and resets them', () => {
    const [line] = toLines([
      [
        0,
        `${ESC}[7m${ESC}[1m${ESC}[32m PASS ${ESC}[39m${ESC}[22m${ESC}[27m ${ESC}[2mpath${ESC}[0m\n`,
      ],
    ]);

    expect(line?.spans).toEqual([
      { text: ' PASS ', style: { inverse: true, bold: true, fg: 2 } },
      { text: ' ', style: {} },
      { text: 'path', style: { dim: true } },
    ]);
  });

  it('reads bright colours, backgrounds and an empty SGR as a reset', () => {
    const [line] = toLines([[0, `${ESC}[91;104mx${ESC}[49my${ESC}[mz\n`]]);

    expect(line?.spans).toEqual([
      { text: 'x', style: { fg: 9, bg: 12 } },
      { text: 'y', style: { fg: 9 } },
      { text: 'z', style: {} },
    ]);
  });

  it('skips extended colours with their arguments', () => {
    const [line] = toLines([[0, `${ESC}[38;5;208;1ma${ESC}[48;2;1;2;3;31mb\n`]]);

    expect(line?.spans).toEqual([
      { text: 'a', style: { bold: true } },
      { text: 'b', style: { bold: true, fg: 1 } },
    ]);
  });

  it.each([
    [30, { fg: 0 }],
    [37, { fg: 7 }],
    [90, { fg: 8 }],
    [97, { fg: 15 }],
    [40, { bg: 0 }],
    [47, { bg: 7 }],
    [100, { bg: 8 }],
    [107, { bg: 15 }],
    [29, {}],
    [38, {}],
    [48, {}],
    [50, {}],
    [89, {}],
    [98, {}],
    [99, {}],
    [108, {}],
  ])('reads SGR %i at the edges of the colour ranges', (code, style) => {
    expect(toLines([[0, `${ESC}[${code}mx\n`]])[0]?.spans[0]?.style).toEqual(style);
  });

  it.each([
    ['bold', '1', '22'],
    ['dim', '2', '22'],
    ['inverse', '7', '27'],
    ['foreground', '31', '39'],
    ['background', '41', '49'],
  ])('starts a new span when only the %s changes', (_name, on, off) => {
    const [line] = toLines([[0, `a${ESC}[${on}mb${ESC}[${off}mc\n`]]);

    expect(line?.spans.map((span) => span.text)).toEqual(['a', 'b', 'c']);
  });

  it('skips the arguments of a 256-colour background and keeps the codes after it', () => {
    const [line] = toLines([[0, `${ESC}[48;5;20;1;32mx\n`]]);

    expect(line?.spans).toEqual([{ text: 'x', style: { bold: true, fg: 2 } }]);
  });

  it('treats a carriage return before a newline as the end of the line', () => {
    expect(toLines([[0, 'a\r\nb\n']])).toEqual([
      { time: 0, spans: [{ text: 'a', style: {} }] },
      { time: 0, spans: [{ text: 'b', style: {} }] },
    ]);
  });

  it('writes after a carriage return at the start of the output as a new line', () => {
    expect(toLines([[0, '\rx\n']])).toEqual([{ time: 0, spans: [{ text: 'x', style: {} }] }]);
  });

  it('ignores an escape sequence cut at the end of a chunk', () => {
    expect(toLines([[0, `a${ESC}[1`]])).toEqual([{ time: 0, spans: [{ text: 'a', style: {} }] }]);
    expect(toLines([[0, `a${ESC}]0;never closed`]])).toEqual([
      { time: 0, spans: [{ text: 'a', style: {} }] },
    ]);
  });

  it('drops cursor movements, OSC titles and control characters', () => {
    expect(toLines([[0, `${ESC}[2Ka${ESC}]0;title\u0007b\u0008${ESC}7c\n`]])).toEqual([
      { time: 0, spans: [{ text: 'abc', style: {} }] },
    ]);
  });

  it('replaces a line rewritten after a carriage return, keeping its first time', () => {
    expect(
      toLines([
        [1, 'progress 1'],
        [2, '\rprogress 2\r\n'],
        [3, 'next\n'],
      ]),
    ).toEqual([
      { time: 1, spans: [{ text: 'progress 2', style: {} }] },
      { time: 3, spans: [{ text: 'next', style: {} }] },
    ]);
  });
});

describe('retime', () => {
  const timing = { start: 1, maxGap: 0.5, maxDuration: 10 };

  it('caps the pauses between lines and starts after the prompt', () => {
    expect(retime([3, 3.2, 9, 9.1], timing)).toEqual([1, 1.2, 1.7, 1.8]);
  });

  it('scales a recording longer than the maximum down to it', () => {
    const times = Array.from({ length: 41 }, (_, i) => i * 0.5);

    const result = retime(times, timing);

    expect(result.at(0)).toBe(1);
    expect(result.at(-1)).toBeCloseTo(11);
    expect(result.at(1)).toBeCloseTo(1.25);
  });

  it('keeps a recording exactly as long as the maximum unscaled', () => {
    expect(retime([0, 0.5], { start: 0, maxGap: 1, maxDuration: 0.5 })).toEqual([0, 0.5]);
  });

  it('never moves a line before the previous one', () => {
    expect(retime([2, 1, 3], { start: 0, maxGap: 5, maxDuration: 100 })).toEqual([0, 0, 2]);
  });
});

describe('renderSvg', () => {
  const header = { width: 20, height: 3, title: 'Unit <tests>', command: 'npm run test:unit' };
  const options = { start: 1, maxGap: 1, maxDuration: 10, hold: 5, step: 0.1 };

  it('shows the command, then each line, escaped, clipped to the width', () => {
    const svg = renderSvg(
      {
        header,
        events: [
          [0, 'a & b < c\n'],
          [0.5, 'x'.repeat(30) + '\n'],
        ],
      },
      options,
    );

    expect(svg).toContain('<title>Unit &lt;tests&gt;</title>');
    expect(svg).toContain('>npm run test:unit</text>');
    expect(svg).toContain('>a &amp; b &lt; c</text>');
    expect(svg).toContain(`>${'x'.repeat(20)}</text>`);
    expect(svg).not.toContain('x'.repeat(21));
  });

  it('gives every distinct time its own keyframes over one loop of the recording plus the hold', () => {
    const svg = renderSvg(
      {
        header,
        events: [
          [0, 'one\n'],
          [0.5, 'two\n'],
        ],
      },
      options,
    );

    expect(svg).toContain(
      '.g0{animation:k0 6.50s steps(1,end) infinite}@keyframes k0{0%{opacity:0}4.615%{opacity:1}}',
    );
    expect(svg).toContain('@keyframes k1{0%{opacity:0}15.385%{opacity:1}}');
    expect(svg).toContain('@keyframes k2{0%{opacity:0}23.077%{opacity:1}}');
    expect(svg).toMatch(/<g class="l g2">.*>two<\/text><\/g>/);
  });

  it('scrolls one line height per line past the screen and starts there with reduced motion', () => {
    const events: [number, string][] = ['a', 'b', 'c', 'd'].map((text, i) => [i, `${text}\n`]);

    const svg = renderSvg({ header, events }, options);

    expect(svg).toContain(
      '@keyframes s{0%{transform:translateY(0)}33.333%{transform:translateY(-18px)}44.444%{transform:translateY(-36px)}}',
    );
    expect(svg).toContain('#s{transform:translateY(-36px)}');
  });

  it('draws a background behind inverse text in the foreground colour', () => {
    const svg = renderSvg({ header, events: [[0, `${ESC}[7m${ESC}[32m OK ${ESC}[0m\n`]] }, options);

    expect(svg).toContain('width="31.2" height="17" fill="#3fb950"/>');
    expect(svg).toContain('fill="#0d1117" textLength="31.2"');
  });

  it('leaves the trailing blank lines out', () => {
    const svg = renderSvg({ header, events: [[0, 'done\n\n\n']] }, options);

    expect(svg.match(/class="l /g)).toHaveLength(2);
  });

  it('lays the window out from the width and height of the cast', () => {
    const svg = renderSvg({ header, events: [[0, 'ab\n']] }, options);

    expect(svg).toContain('width="192" height="124" viewBox="0 0 192 124"');
    expect(svg).toContain('<rect x="0" y="43" width="192" height="72"/>');
    expect(svg).toContain('<text x="96" y="22" fill="#8b949e" text-anchor="middle">');
    expect(svg).toContain(
      '<text x="18.0" y="32" fill="#3fb950" font-weight="700" textLength="15.6"',
    );
    expect(svg).toContain(
      '<text x="33.6" y="32" fill="#c9d1d9" font-weight="700" textLength="132.6"',
    );
    expect(svg).toContain('<text x="18.0" y="50" fill="#c9d1d9" textLength="15.6"');
  });

  it('places each span after the previous one and draws a background only where there is one', () => {
    const svg = renderSvg(
      { header, events: [[0, `ab${ESC}[44m  ${ESC}[49m${ESC}[2mcd${ESC}[0m\n`]] },
      options,
    );

    expect(svg).toContain('<rect x="33.6" y="38" width="15.6" height="17" fill="#58a6ff"/>');
    expect(svg).toContain('<text x="49.2" y="50" fill="#c9d1d9" opacity="0.6" textLength="15.6"');
    expect(svg.match(/<rect x="[\d.]+" y="38"/g)).toHaveLength(1);
    expect(svg.match(/textLength/g)).toHaveLength(4);
  });

  it('clips a line exactly at the width, across spans', () => {
    const svg = renderSvg(
      { header, events: [[0, `${'a'.repeat(18)}${ESC}[1mbcd${ESC}[0mefg\n`]] },
      options,
    );

    expect(svg).toContain('>bc</text>');
    expect(svg).not.toContain('efg');
  });

  it('scrolls once per time even when several lines arrive together', () => {
    const svg = renderSvg(
      {
        header,
        events: [
          [0, 'a\n'],
          [1, 'b\nc\nd\ne\n'],
        ],
      },
      options,
    );

    expect(svg).toMatch(
      /@keyframes s\{0%\{transform:translateY\(0\)\}[\d.]+%\{transform:translateY\(-54px\)\}\}/,
    );
  });
});
