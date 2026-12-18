import {
  basename,
  cacheFileName,
  cacheKeyFor,
  chatFileFromFrame,
  chatFileFromUserAttachment,
  chatFilesFromHistory,
  chatFilesFromMentionedPaths,
  fileExtension,
  fileKindOf,
  fileTypeLabel,
  formatFileSize,
  hashKey,
  mediaPreviewForPath,
  mentionedWorkspacePaths,
  mergeChatFiles,
  middleTruncate,
  safeFileName,
  serverUrl,
  workspaceDownloadPath,
} from '../chat-files';

describe('fileExtension', () => {
  it('returns the lowercased extension', () => {
    expect(fileExtension('Report.PDF')).toBe('pdf');
    expect(fileExtension('archive.tar.gz')).toBe('gz');
  });

  it('returns empty for no dot, dotfiles, trailing dots and long or spaced tails', () => {
    expect(fileExtension('README')).toBe('');
    expect(fileExtension('.env')).toBe('');
    expect(fileExtension('notes.')).toBe('');
    expect(fileExtension('v1.0 final notes')).toBe('');
    expect(fileExtension('file.verylongext')).toBe('');
  });
});

describe('fileKindOf', () => {
  it('prefers the extension', () => {
    expect(fileKindOf('a.pdf')).toBe('pdf');
    expect(fileKindOf('a.docx', 'application/octet-stream')).toBe('word');
    expect(fileKindOf('a.xlsx')).toBe('spreadsheet');
    expect(fileKindOf('a.csv')).toBe('spreadsheet');
    expect(fileKindOf('a.pptx')).toBe('presentation');
    expect(fileKindOf('a.7z')).toBe('archive');
    expect(fileKindOf('a.JPG')).toBe('image');
  });

  it('falls back to the MIME type', () => {
    expect(fileKindOf('download', 'application/pdf')).toBe('pdf');
    expect(fileKindOf('x', 'image/png; charset=binary')).toBe('image');
    expect(fileKindOf('x', 'application/vnd.ms-excel')).toBe('spreadsheet');
    expect(
      fileKindOf('x', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ).toBe('word');
    expect(fileKindOf('x', 'application/vnd.ms-powerpoint')).toBe('presentation');
    expect(fileKindOf('x', 'application/zip')).toBe('archive');
    expect(fileKindOf('x', 'text/plain')).toBe('other');
    expect(fileKindOf('x')).toBe('other');
  });

  it('never treats SVG as an inline picture', () => {
    expect(fileKindOf('logo.svg')).toBe('other');
    expect(fileKindOf('logo', 'image/svg+xml')).toBe('other');
  });
});

describe('fileTypeLabel', () => {
  it('upper-cases short extensions', () => {
    expect(fileTypeLabel('plan.pdf')).toBe('PDF');
    expect(fileTypeLabel('plan.docx')).toBe('DOCX');
  });

  it('returns null when the extension is missing or too long for the glyph', () => {
    expect(fileTypeLabel('Makefile')).toBeNull();
    expect(fileTypeLabel('sheet.numbers')).toBeNull();
  });
});

describe('middleTruncate', () => {
  it('keeps short names', () => {
    expect(middleTruncate('plan.pdf')).toBe('plan.pdf');
  });

  it('keeps the extension and both ends of a long name', () => {
    const out = middleTruncate('Quarterly-report-2026-final-version.pdf', 24);
    expect(out.endsWith('.pdf')).toBe(true);
    expect(out.startsWith('Quarterly')).toBe(true);
    expect(out).toContain('…');
    expect(Array.from(out).length).toBe(24);
  });

  it('handles names without an extension', () => {
    const out = middleTruncate('a-very-long-name-without-any-extension-at-all', 20);
    expect(out).toContain('…');
    expect(Array.from(out).length).toBe(20);
  });

  it('counts characters, not UTF-16 units', () => {
    const name = `${'季度报告'.repeat(10)}.pdf`;
    const out = middleTruncate(name, 16);
    expect(Array.from(out).length).toBe(16);
    expect(out.endsWith('.pdf')).toBe(true);
  });
});

describe('formatFileSize', () => {
  it('formats 1024-based sizes', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2 MB');
    expect(formatFileSize(12.4 * 1024 * 1024)).toBe('12 MB');
    expect(formatFileSize(3 * 1024 ** 3)).toBe('3 GB');
  });

  it('clamps nonsense to zero bytes', () => {
    expect(formatFileSize(-5)).toBe('0 B');
    expect(formatFileSize(Number.NaN)).toBe('0 B');
  });
});

describe('url helpers', () => {
  it('builds workspace download paths without rewriting the path', () => {
    expect(workspaceDownloadPath('main', 'outbound/a b.pdf')).toBe(
      '/api/agents/main/workspace/download?path=outbound%2Fa%20b.pdf',
    );
    // Leading slash is host-absolute on the server; it must survive.
    expect(workspaceDownloadPath('main', '/srv/out/x.pdf')).toBe(
      '/api/agents/main/workspace/download?path=%2Fsrv%2Fout%2Fx.pdf',
    );
  });

  it('turns host-absolute media paths into file:// preview sources', () => {
    expect(mediaPreviewForPath('main', 'outbound/a.png', 'image/png')).toBe(
      '/api/agents/main/media/preview?source=outbound%2Fa.png&mime_type=image%2Fpng',
    );
    expect(mediaPreviewForPath('main', '/srv/a.png')).toBe(
      '/api/agents/main/media/preview?source=file%3A%2F%2F%2Fsrv%2Fa.png',
    );
  });

  it('joins a base URL and an API path', () => {
    expect(serverUrl('https://example.test', '/api/x')).toBe('https://example.test/api/x');
    expect(serverUrl('https://example.test/', 'api/x')).toBe('https://example.test/api/x');
  });

  it('takes the last component of either separator', () => {
    expect(basename('outbound/dir/a.pdf')).toBe('a.pdf');
    expect(basename('C:\\out\\b.txt')).toBe('b.txt');
    expect(basename('')).toBe('');
  });
});

describe('chatFileFromFrame', () => {
  it('reads a workspace image frame', () => {
    const url = '/api/agents/main/media/preview?source=outbound%2Fchart.png&mime_type=image%2Fpng';
    expect(
      chatFileFromFrame(
        { type: 'attachment', kind: 'image', url, preview_url: url, mime_type: 'image/png' },
        'main',
      ),
    ).toEqual({ key: `url:${url}`, name: 'chart.png', kind: 'image', mime: 'image/png', url });
  });

  it('downloads a file frame through workspace/download built from its path', () => {
    const file = chatFileFromFrame(
      {
        type: 'attachment',
        kind: 'file',
        url: '/api/agents/main/media/preview?source=outbound%2Freport.docx',
        path: 'outbound/report.docx',
        filename: 'Report.docx',
      },
      'main',
    );
    expect(file).toEqual({
      key: 'path:outbound/report.docx',
      name: 'Report.docx',
      kind: 'word',
      url: '/api/agents/main/workspace/download?path=outbound%2Freport.docx',
    });
  });

  it('keeps an inline payload when there is no server copy', () => {
    const file = chatFileFromFrame(
      { type: 'attachment', kind: 'image', mime_type: 'image/png', data: 'iVBORw0K' },
      'main',
    );
    expect(file).toMatchObject({ name: '', kind: 'image', mime: 'image/png', data: 'iVBORw0K' });
    expect(file?.url).toBeUndefined();
    expect(file?.key).toBe(`data:${hashKey('iVBORw0K')}`);
  });

  it('treats an unnamed image without a MIME as a picture', () => {
    const file = chatFileFromFrame(
      { type: 'attachment', kind: 'image', url: '/api/agents/main/media/preview?source=x' },
      'main',
    );
    expect(file?.kind).toBe('image');
  });

  it('ignores off-server URLs and empty frames', () => {
    expect(
      chatFileFromFrame(
        { type: 'attachment', kind: 'file', url: 'https://elsewhere.test/a' },
        'main',
      ),
    ).toBeNull();
    expect(chatFileFromFrame({ type: 'attachment', kind: 'file' }, 'main')).toBeNull();
  });
});

describe('chatFilesFromHistory', () => {
  it('reads media blocks on tool and assistant rows', () => {
    const files = chatFilesFromHistory(
      {
        role: 'tool',
        content: [
          { type: 'tool_result', id: 'c1', name: 'send_file', output: 'sent' },
          {
            type: 'file',
            workspace_path: 'outbound/plan.pdf',
            filename: 'plan.pdf',
            media_type: 'application/pdf',
          },
          { type: 'image', workspace_path: 'outbound/chart.png', media_type: 'image/png' },
        ],
      },
      'main',
    );
    expect(files).toEqual([
      {
        key: 'path:outbound/plan.pdf',
        name: 'plan.pdf',
        kind: 'pdf',
        mime: 'application/pdf',
        url: '/api/agents/main/workspace/download?path=outbound%2Fplan.pdf',
      },
      {
        key: 'path:outbound/chart.png',
        name: 'chart.png',
        kind: 'image',
        mime: 'image/png',
        url: '/api/agents/main/media/preview?source=outbound%2Fchart.png&mime_type=image%2Fpng',
      },
    ]);
  });

  it('ignores user rows and blocks without a workspace path', () => {
    expect(
      chatFilesFromHistory(
        { role: 'user', content: [{ type: 'file', workspace_path: 'inbound/a.pdf' }] },
        'main',
      ),
    ).toEqual([]);
    expect(
      chatFilesFromHistory(
        { role: 'assistant', content: [{ type: 'text', text: 'hi' }] as never },
        'main',
      ),
    ).toEqual([]);
  });

  it('loads video and audio through media preview, and leaves SVG as a file', () => {
    const [video, audio, svg] = chatFilesFromHistory(
      {
        role: 'assistant',
        content: [
          { type: 'video', workspace_path: 'outbound/clip.mp4', media_type: 'video/mp4' },
          { type: 'audio', workspace_path: 'outbound/note.mp3', media_type: 'audio/mpeg' },
          {
            type: 'image',
            workspace_path: 'outbound/mark.svg',
            filename: 'mark.svg',
            media_type: 'image/svg+xml',
          },
        ],
      },
      'main',
    );
    expect(video.kind).toBe('video');
    expect(audio.kind).toBe('audio');
    expect(video.url).toContain('/media/preview?');
    expect(audio.url).toContain('/media/preview?');
    expect(svg.kind).not.toBe('image');
    expect(svg.url).toContain('/workspace/download?');
  });
});

describe('chatFileFromUserAttachment', () => {
  it('turns a user document into a download card and skips pictures', () => {
    expect(
      chatFileFromUserAttachment('main', {
        type: 'image',
        workspace_path: 'inbound/a.png',
        media_type: 'image/png',
      }),
    ).toBeNull();
    expect(
      chatFileFromUserAttachment('main', {
        type: 'file',
        workspace_path: 'inbound/notes.pdf',
        filename: 'notes.pdf',
        media_type: 'application/pdf',
      })?.url,
    ).toBe('/api/agents/main/workspace/download?path=inbound%2Fnotes.pdf');
  });
});

describe('cache helpers', () => {
  it('merges by key, keeping order', () => {
    const a = { key: 'a', name: 'a', kind: 'other' as const };
    const b = { key: 'b', name: 'b', kind: 'other' as const };
    expect(mergeChatFiles([a], [b, a]).map(f => f.key)).toEqual(['a', 'b']);
  });

  it('makes names safe as one path component', () => {
    expect(safeFileName('../../etc/passwd', 'file')).toBe('_.._etc_passwd');
    expect(safeFileName('a:b?.pdf', 'file')).toBe('a_b_.pdf');
    expect(safeFileName('', 'file')).toBe('file');
  });

  it('borrows an extension from the MIME for the system viewer', () => {
    expect(cacheFileName({ name: '', kind: 'image', mime: 'image/jpeg' })).toBe('image.jpg');
    expect(cacheFileName({ name: 'report', kind: 'pdf', mime: 'application/pdf' })).toBe(
      'report.pdf',
    );
    expect(cacheFileName({ name: 'plan.docx', kind: 'word' })).toBe('plan.docx');
  });

  it('separates accounts and files in the cache key', () => {
    const one = cacheKeyFor('server\nuser-1', { key: 'path:a.pdf' });
    expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{8}$/);
    expect(cacheKeyFor('server\nuser-2', { key: 'path:a.pdf' })).not.toBe(one);
    expect(cacheKeyFor('server\nuser-1', { key: 'path:b.pdf' })).not.toBe(one);
    expect(cacheKeyFor('server\nuser-1', { key: 'path:a.pdf' })).toBe(one);
  });

  it('keeps agents and deliveries of the same path apart in the cache key', () => {
    const scope = 'server\nuser-1';
    const sent = (agent: string, turn: string) =>
      chatFileFromFrame(
        { type: 'attachment', kind: 'file', path: 'outbound/report.pdf', turn_id: turn },
        agent,
      );
    const first = sent('writer', 'turn-1');
    const other = sent('reviewer', 'turn-1');
    const rewrite = sent('writer', 'turn-2');
    if (!first || !other || !rewrite) {
      throw new Error('expected files');
    }
    expect(first.delivery).toBe('turn-1');
    expect(cacheKeyFor(scope, other)).not.toBe(cacheKeyFor(scope, first));
    expect(cacheKeyFor(scope, rewrite)).not.toBe(cacheKeyFor(scope, first));
    expect(cacheKeyFor(scope, { ...first })).toBe(cacheKeyFor(scope, first));

    const [stored] = chatFilesFromHistory(
      {
        id: 'msg-9',
        role: 'tool',
        content: [{ type: 'file', workspace_path: 'outbound/report.pdf' }] as never,
      },
      'writer',
    );
    expect(stored.delivery).toBe('msg-9');
    expect(cacheKeyFor(scope, stored)).not.toBe(cacheKeyFor(scope, first));
  });
});

describe('chatFileFromFrame download links', () => {
  it('keeps a server-built download link (team member workspaces)', () => {
    const url = '/api/agents/member-1/workspace/download?path=outbound%2Fa.pdf';
    const file = chatFileFromFrame(
      { type: 'attachment', kind: 'file', url, path: 'outbound/a.pdf' },
      'room',
    );
    expect(file?.url).toBe(url);
  });
});

describe('mentionedWorkspacePaths', () => {
  it('finds paths an expert names without a delivery tool', () => {
    expect(
      mentionedWorkspacePaths(
        '报告已生成：outbound/季度报告.docx，图表在 `outbound/charts/趋势.png`。',
      ),
    ).toEqual(['outbound/季度报告.docx', 'outbound/charts/趋势.png']);
  });

  it('strips ./ and workspace/ prefixes and dedupes', () => {
    expect(
      mentionedWorkspacePaths('./outbound/a.pdf 与 workspace/outbound/a.pdf 与 outbound/a.pdf'),
    ).toEqual(['outbound/a.pdf']);
  });

  it('ignores fenced code blocks and URLs', () => {
    const text = [
      '示例：',
      '```',
      'save("outbound/example.docx")',
      '```',
      '链接 https://example.com/outbound/report.docx 不是本地文件。',
      '真文件 outbound/real.docx',
    ].join('\n');
    expect(mentionedWorkspacePaths(text)).toEqual(['outbound/real.docx']);
  });

  it('rejects placeholders, unknown folders and unlisted extensions', () => {
    expect(
      mentionedWorkspacePaths(
        'outbound/your-report.docx outbound/.../x.pdf src/index.ts outbound/run.exe outbound/noext',
      ),
    ).toEqual([]);
  });

  it('keeps spaces inside a file name but stops at the extension', () => {
    expect(mentionedWorkspacePaths('见 outbound/my report final.pdf，后续再说')).toEqual([
      'outbound/my report final.pdf',
    ]);
  });
});

describe('chatFilesFromMentionedPaths', () => {
  it('builds mentioned cards through the download and preview channels', () => {
    const files = chatFilesFromMentionedPaths(
      'main',
      '文件 outbound/report.docx 和 outbound/chart.png',
    );
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      key: 'path:outbound/report.docx',
      name: 'report.docx',
      kind: 'word',
      mentioned: true,
    });
    expect(files[0].url).toContain('/workspace/download?path=outbound%2Freport.docx');
    expect(files[1].kind).toBe('image');
    expect(files[1].url).toContain('/media/preview?');
  });

  it('skips files the turn already delivered', () => {
    const delivered = chatFilesFromMentionedPaths('main', 'outbound/report.docx').map(file => ({
      ...file,
      mentioned: undefined,
    }));
    expect(
      chatFilesFromMentionedPaths('main', '见 outbound/report.docx 与 outbound/new.pdf', delivered),
    ).toHaveLength(1);
  });
});
