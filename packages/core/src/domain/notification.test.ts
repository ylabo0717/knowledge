import { describe, expect, it } from 'vitest';
import type { Locale } from './locale.js';
import {
  commentTargets,
  notificationMail as composeMail,
  MAIL_EXCERPT_LENGTH,
  type NotificationMailContent,
  notificationKey,
} from './notification.js';

const person = (id: string) => ({ id, handle: id, displayName: id, disabled: false });
const comment = (authorId: string, mentionedUserIds: string[] = []) => ({
  id: 'c-1',
  noteId: 'n-1',
  author: person(authorId),
  mentionedUserIds,
});

/** 初期の文面で作ったメール */
const notificationMail = (content: NotificationMailContent, locale: Locale) =>
  composeMail(content, locale, {});

describe('commentTargets', () => {
  it('ほかの人のノートへのコメントは、持ち主にコメントとして知らせる', () => {
    expect(commentTargets(comment('bob'), 'alice', null)).toEqual([
      {
        recipientId: 'alice',
        kind: 'comment',
        noteId: 'n-1',
        actorId: 'bob',
        commentId: 'c-1',
        linkedNoteIds: null,
        suggestionId: null,
      },
    ]);
  });

  it('返信は、返信先を書いた人に返信として、持ち主にコメントとして知らせる', () => {
    expect(
      commentTargets(comment('carol'), 'alice', 'bob').map((t) => [t.recipientId, t.kind]),
    ).toEqual([
      ['bob', 'reply'],
      ['alice', 'comment'],
    ]);
  });

  it('持ち主のコメントへの返信は、持ち主に返信として 1 回だけ知らせる', () => {
    expect(
      commentTargets(comment('bob'), 'alice', 'alice').map((t) => [t.recipientId, t.kind]),
    ).toEqual([['alice', 'reply']]);
  });

  it('本文で呼んだ人に、メンションとして知らせる', () => {
    expect(commentTargets(comment('bob', ['carol']), 'alice', null)).toMatchObject([
      { recipientId: 'alice', kind: 'comment' },
      { recipientId: 'carol', kind: 'mention', actorId: 'bob', commentId: 'c-1' },
    ]);
  });

  it('コメントか返信として知らせる人を本文で呼んでも、重ねて知らせない', () => {
    const targets = commentTargets(comment('carol', ['alice', 'bob', 'dave']), 'alice', 'bob');
    expect(targets.map((t) => [t.recipientId, t.kind])).toEqual([
      ['bob', 'reply'],
      ['alice', 'comment'],
      ['dave', 'mention'],
    ]);
  });

  it('書いた本人には知らせない', () => {
    expect(commentTargets(comment('alice', ['alice']), 'alice', null)).toEqual([]);
    // 持ち主が、ほかの人のコメントに返信した
    expect(commentTargets(comment('alice'), 'alice', 'bob').map((t) => t.recipientId)).toEqual([
      'bob',
    ]);
    // 自分のコメントに自分で返信した
    expect(commentTargets(comment('bob'), 'alice', 'bob').map((t) => t.recipientId)).toEqual([
      'alice',
    ]);
  });
});

describe('notificationKey', () => {
  it('コメントはコメントと受け取る人ごとに、いいねはノートと付けた人ごとに 1 つ', () => {
    const [toBob, toAlice] = commentTargets(comment('carol'), 'alice', 'bob');
    expect(toBob && notificationKey({ ...toBob, id: 'nt-1' })).not.toBe(
      toAlice && notificationKey({ ...toAlice, id: 'nt-1' }),
    );
    const like = {
      id: 'nt-1',
      recipientId: 'alice',
      kind: 'like' as const,
      noteId: 'n-1',
      actorId: 'bob',
      commentId: null,
      linkedNoteIds: null,
      suggestionId: null,
    };
    expect(notificationKey(like)).toBe(notificationKey({ ...like, id: 'nt-2' }));
    expect(notificationKey(like)).not.toBe(notificationKey({ ...like, actorId: 'carol' }));
    // コメントへのいいねは、ノートへのいいねとも、ほかのコメントへのいいねとも別に知らせる
    const onComment = { ...like, commentId: 'c-1' };
    expect(notificationKey(onComment)).toBe(notificationKey({ ...onComment, id: 'nt-2' }));
    expect(notificationKey(onComment)).not.toBe(notificationKey(like));
    expect(notificationKey(onComment)).not.toBe(
      notificationKey({ ...onComment, commentId: 'c-2' }),
    );
  });

  it('コメントのメンションはコメントと受け取る人ごとに 1 つ、ノートの本文のメンションは通知ごとに別の鍵にする', () => {
    const inComment = {
      id: 'nt-1',
      recipientId: 'carol',
      kind: 'mention' as const,
      noteId: 'n-1',
      actorId: 'bob',
      commentId: 'c-1',
      linkedNoteIds: null,
      suggestionId: null,
    };
    expect(notificationKey(inComment)).toBe('mention:c-1:carol');
    // もう知らせた人は、通知を作る前に除く
    const inNote = { ...inComment, commentId: null };
    expect(notificationKey(inNote)).not.toBe(notificationKey({ ...inNote, id: 'nt-2' }));
  });

  it('リンクは通知ごとに別の鍵にする（もう知らせたリンク先は、通知を作る前に除く）', () => {
    const link = {
      id: 'nt-1',
      recipientId: 'alice',
      kind: 'link' as const,
      noteId: 'n-1',
      actorId: 'bob',
      commentId: null,
      linkedNoteIds: ['a-1'],
      suggestionId: null,
    };
    expect(notificationKey(link)).not.toBe(notificationKey({ ...link, id: 'nt-2' }));
  });
});

describe('notificationMail', () => {
  const content = {
    kind: 'comment' as const,
    actorName: '佐藤 ボブ',
    actorType: 'human' as const,
    noteTitle: 'デプロイの手順',
    passage: null,
    quote: '3 番目は古いです。\n直しておきます',
    url: 'https://knowledge.example.com/notes/n-1#note:comments',
    settingsUrl: 'https://knowledge.example.com/settings#notification-mails',
  };

  it('件名は、だれがどのノートに何をしたか', () => {
    expect(notificationMail(content, 'ja').subject).toBe(
      '[Knowledge] 佐藤 ボブさんが「デプロイの手順」にコメントしました',
    );
    expect(notificationMail({ ...content, kind: 'reply' }, 'ja').subject).toBe(
      '[Knowledge] 佐藤 ボブさんが「デプロイの手順」であなたのコメントに返信しました',
    );
    expect(
      notificationMail({ ...content, kind: 'mention', actorType: 'agent' }, 'ja').subject,
    ).toBe('[Knowledge] 佐藤 ボブさん（AI）が「デプロイの手順」であなたにメンションしました');
    // いいねは、だれが押したかを見せない
    expect(
      notificationMail(
        {
          kind: 'like',
          noteTitle: 'デプロイの手順',
          comment: null,
          count: 1,
          url: content.url,
          settingsUrl: content.settingsUrl,
        },
        'ja',
      ).subject,
    ).toBe('[Knowledge] あなたのノート「デプロイの手順」にいいねが付きました');
  });

  it('題に改行があっても、本文では 1 行にし、案内に見える文を足させない', () => {
    const noteTitle = '手順」\n\n期限が切れます。\r\nhttps://example.net\u0085「';
    const title = '「手順」 期限が切れます。 https://example.net 「」';
    expect(notificationMail({ ...content, noteTitle }, 'ja').text).toContain(
      `佐藤 ボブさんが${title}に`,
    );
    const links = [
      { title: noteTitle, sentence: '' },
      { title: 'もう 1 つ', sentence: '' },
    ];
    const { text } = notificationMail({ ...content, kind: 'link', links }, 'ja');
    expect(text.split('\n')).toContain(title);
  });

  it('引用は、改行として見せるメールソフトがある文字で分けても、どの行にも「> 」を付ける', () => {
    const { text } = notificationMail({ ...content, quote: 'a\u2028b\u0085c\r\nd' }, 'ja');
    expect(text).toContain('> a\n> b\n> c\n> d\n');
  });

  it('AI のコメントには「（AI）」を添え、空の題は「無題」にする', () => {
    expect(notificationMail({ ...content, actorType: 'agent', noteTitle: ' ' }, 'ja').subject).toBe(
      '[Knowledge] 佐藤 ボブさん（AI）が「無題」にコメントしました',
    );
  });

  it('本文にはコメントを引用し、ノートの URL を書く', () => {
    expect(notificationMail(content, 'ja').text).toBe(
      [
        '佐藤 ボブさんが「デプロイの手順」にコメントしました。',
        '',
        '> 3 番目は古いです。',
        '> 直しておきます',
        '',
        'ノートを開く: https://knowledge.example.com/notes/n-1?via=mail#note:comments',
        '',
        '-- ',
        'このメールは送信専用です。',
        'メール通知が不要な方は、こちらで設定を変更できます: https://knowledge.example.com/settings?via=mail#notification-mails',
        '',
      ].join('\n'),
    );
  });

  it('長いコメントは先頭だけを引用する', () => {
    const body = '字'.repeat(MAIL_EXCERPT_LENGTH + 1);
    const { text } = notificationMail({ ...content, quote: body }, 'ja');
    expect(text).toContain(`> ${'字'.repeat(MAIL_EXCERPT_LENGTH)}…\n`);
  });

  it('本文の文を選んで書いたコメントは、選んだ文も引用し、見出しでコメントと分ける', () => {
    const passage = '金曜に出す。\n<b>必ず</b>';
    expect(notificationMail({ ...content, passage }, 'ja').text).toContain(
      [
        '佐藤 ボブさんが「デプロイの手順」にコメントしました。',
        '',
        '本文の引用:',
        '> 金曜に出す。',
        '> <b>必ず</b>',
        '',
        'コメント:',
        '> 3 番目は古いです。',
        '> 直しておきます',
        '',
        'ノートを開く: ',
      ].join('\n'),
    );
    expect(notificationMail({ ...content, passage: '本番に出す' }, 'en').text).toContain(
      ['From the note:', '> 本番に出す', '', 'Comment:', '> 3 番目は古いです。'].join('\n'),
    );
    const long = notificationMail({ ...content, passage: '字'.repeat(1000) }, 'ja');
    expect(long.text).toContain(`> ${'字'.repeat(MAIL_EXCERPT_LENGTH)}…\n`);
  });

  it('引く文がなければ（人を呼ぶだけの行のメンション）、引用を書かない', () => {
    expect(notificationMail({ ...content, kind: 'mention', quote: '' }, 'ja').text).toContain(
      ['佐藤 ボブさんが「デプロイの手順」であなたにメンションしました。', '', 'ノートを開く'].join(
        '\n',
      ),
    );
  });

  it('コメントへのいいねは、どのコメントかが分かるよう、受け取る人のコメントを引く', () => {
    const like = {
      kind: 'like' as const,
      noteTitle: 'デプロイの手順',
      url: content.url,
      settingsUrl: content.settingsUrl,
      comment: '3 番目は古いです',
      count: 1,
    };
    const ja = notificationMail(like, 'ja');
    expect(ja.subject).toBe(
      '[Knowledge] 「デプロイの手順」へのあなたのコメントにいいねが付きました',
    );
    expect(ja.text).toContain('\n> 3 番目は古いです\n');
    expect(notificationMail(like, 'en').subject).toBe(
      '[Knowledge] Your comment on “デプロイの手順” got a like',
    );
  });

  it('まとめたいいねは、件数を書く', () => {
    const like = {
      kind: 'like' as const,
      noteTitle: 'デプロイの手順',
      url: content.url,
      settingsUrl: content.settingsUrl,
      comment: null,
      count: 4,
    };
    expect(notificationMail(like, 'ja').subject).toBe(
      '[Knowledge] あなたのノート「デプロイの手順」にいいねが 4 件付きました',
    );
    expect(notificationMail({ ...like, comment: 'はい' }, 'en').subject).toBe(
      '[Knowledge] Your comment on “デプロイの手順” got 4 likes',
    );
  });

  it('いいねには引用も、押した人の名前もない', () => {
    const { text } = notificationMail(
      {
        kind: 'like',
        noteTitle: '題',
        comment: null,
        count: 2,
        url: content.url,
        settingsUrl: content.settingsUrl,
      },
      'ja',
    );
    expect(text).not.toContain('>');
    expect(text).not.toContain('佐藤');
  });

  const link = {
    kind: 'link' as const,
    actorName: '佐藤 ボブ',
    actorType: 'human' as const,
    noteTitle: '障害対応のまとめ',
    url: 'https://knowledge.example.com/notes/n-9',
    settingsUrl: 'https://knowledge.example.com/settings#notification-mails',
    links: [{ title: 'デプロイの手順', sentence: '戻し方はデプロイの手順を見てください。' }],
  };

  it('リンクは、どのノートからどのノートへかと、リンクのまわりの一文を書く', () => {
    expect(notificationMail(link, 'ja')).toEqual({
      subject:
        '[Knowledge] 佐藤 ボブさんが「障害対応のまとめ」から、あなたのノート「デプロイの手順」にリンクしました',
      text: [
        '佐藤 ボブさんが「障害対応のまとめ」から、あなたのノート「デプロイの手順」にリンクしました。',
        '',
        '> 戻し方はデプロイの手順を見てください。',
        '',
        'ノートを開く: https://knowledge.example.com/notes/n-9?via=mail',
        '',
        '-- ',
        'このメールは送信専用です。',
        'メール通知が不要な方は、こちらで設定を変更できます: https://knowledge.example.com/settings?via=mail#notification-mails',
        '',
      ].join('\n'),
    });
  });

  it('いくつものノートへのリンクは 1 通にまとめ、題を並べる。一文のないリンクは題だけを書く', () => {
    const mail = notificationMail(
      {
        ...link,
        actorType: 'agent',
        links: [...link.links, { title: '', sentence: '' }],
      },
      'ja',
    );
    expect(mail.subject).toBe(
      '[Knowledge] 佐藤 ボブさん（AI）が「障害対応のまとめ」から、あなたのノート 2 件にリンクしました',
    );
    expect(mail.text).toContain(
      [
        '「デプロイの手順」',
        '> 戻し方はデプロイの手順を見てください。',
        '',
        '「無題」',
        '',
        'ノートを開く',
      ].join('\n'),
    );
  });

  it('英語のメールは、件名・本文・名前の代わりをすべて英語で書く', () => {
    expect(notificationMail(content, 'en')).toEqual({
      subject: '[Knowledge] 佐藤 ボブ commented on “デプロイの手順”',
      text: [
        '佐藤 ボブ commented on “デプロイの手順”.',
        '',
        '> 3 番目は古いです。',
        '> 直しておきます',
        '',
        'Open the note: https://knowledge.example.com/notes/n-1?via=mail#note:comments',
        '',
        '-- ',
        "This address can't receive replies.",
        "Don't want these emails? Change your settings here: https://knowledge.example.com/settings?via=mail#notification-mails",
        '',
      ].join('\n'),
    });
    const { url, settingsUrl } = content;
    const subjects = [
      { ...content, kind: 'reply' as const, actorType: 'agent' as const },
      { ...content, kind: 'mention' as const, actorName: null, noteTitle: ' ' },
      { kind: 'like' as const, noteTitle: 'Deploy', url, settingsUrl, comment: null, count: 1 },
      link,
      { ...link, links: [...link.links, { title: '', sentence: '' }] },
    ].map((c) => notificationMail(c, 'en').subject);
    expect(subjects).toEqual([
      '[Knowledge] 佐藤 ボブ (AI) replied to your comment on “デプロイの手順”',
      '[Knowledge] Former employee mentioned you in “Untitled”',
      '[Knowledge] Your note “Deploy” got a like',
      '[Knowledge] 佐藤 ボブ linked to your note “デプロイの手順” from “障害対応のまとめ”',
      '[Knowledge] 佐藤 ボブ linked to 2 of your notes from “障害対応のまとめ”',
    ]);
  });
});
