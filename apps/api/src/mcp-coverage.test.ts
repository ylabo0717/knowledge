import { MemoryApiTokenRepository, MemoryUserRepository } from '@knowledge/adapters';
import { contract, type OperationAuth, requestableOperation } from '@knowledge/contract';
import { hasScope, type TokenScope } from '@knowledge/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { implement, ORPCError, type Router, traverseContractProcedures } from '@orpc/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { RequestContext } from './context.js';
import { mcpEndpoint } from './mcp.js';
import { documented } from './openapi.js';

/**
 * API の操作と MCP のツールの対応表。API でできることを MCP からもできるようにするため、
 * どの操作にも、呼ぶツールか、本人への依頼か、ない理由を必ず決める。操作かツールを足すと、ここに書くまでテストが落ちる
 */
type Coverage =
  /** 1 つの操作を、使い方ごとにいくつかのツールに分けたもの */
  | ToolCoverage[]
  /** トークンではできないので、request_operation で本人に依頼する。実行の試験は operation-requests.test.ts */
  | { requestable: true }
  /** MCP に載せない。理由 */
  | { excluded: string }
  | ToolCoverage;

interface ToolCoverage {
  tool: string;
  /** ツールの引数の例。ツールのどの引数も、どれかの例で送る。操作に届くことを確かめる */
  calls: Record<string, unknown>[];
  /** いくつかの操作をまとめたツールで、この操作を選ぶ action */
  action?: string;
  /** 名前を変えて送る操作の入力。操作での名前 → ツールの引数の名前 */
  renamed?: Record<string, string>;
  /** 操作には送らず、ツールが結果を選ぶのに使う引数 */
  own?: string[];
  /** トークンでは断られることがあり、本人にも依頼できる */
  requestable?: true;
  /** ツールで送れない入力と、返さない出力。担当の issue か理由 */
  lacks?: Record<string, string>;
  /** 結果の形（outputSchema）を示さないわけ */
  unpromised?: string;
}

const id = '01936f0e-0000-7000-8000-000000000001';
const bookFields = { title: '本', emoji: '📘', description: '紹介', visibility: 'public' };
const page = { cursor: 'cursor-1', limit: 7 };
const range = { from: '2026-11-02', to: '2026-11-30' };
const SAME_AS_TOOL =
  'create_attachment_upload_url で受け取った URL へ、AI が手元のファイルを直に送る。中身を MCP で送ると、AI の文脈をファイルで埋める';
const BODY_IN_DRAFT = '本文は変わらないので返さない。get_draft で読む';
const CONFIRMED_ON_SCREEN =
  '見つかった文字列を確かめるのは本人。同じ操作を request_operation で依頼する';
const QUOTE_HTML = '画面が、引用した文を版の本文で探すのに使う';

/** 操作を action で選ぶツール */
const changes = (tool: string, action: string, args: Record<string, unknown>) => ({
  tool,
  action,
  calls: [args],
});

const LOGIN_ON_SCREEN = {
  excluded:
    '依頼の URL を開いた本人が、画面でログインしてから元の依頼に戻る。コードと Cookie は AI に渡さない',
};
const HUMAN_ACTIVITY = { excluded: '人が画面を見た記録。AI が呼ぶと、見ていない人の閲覧になる' };
const READ_BY_HUMAN = {
  excluded:
    '既読は人が画面で読んだか片付けた印。AI が付けると、本人が見ていないノートが未読から消える',
};
const DECIDED_BY_WRITER = { excluded: '書き手が画面で決めるので、トークンではできない' };
const SENT_BY_READER = {
  excluded: '読んだ人が画面で選んで送るもので、API の口もログインのセッションだけ',
};
const ASKED_BY_WRITER = {
  excluded:
    '書き手が編集画面から、自分の PC の AI に頼むもの。MCP につながる AI は、読んだ下書きへの案を create_suggestion で直に出せる',
};
const PEER_REVIEW_LATER = {
  excluded:
    '原稿の確認を頼まれた人の AI が使うツールは、まだない。MCP に対応するプルリクエストで足す',
};
const PEER_REVIEW_BY_WRITER = {
  excluded:
    '公開前の原稿をだれに見せるかを決める操作と、その結果。request_operation での依頼とツールは、MCP に対応するプルリクエストで足す',
};
const OWN_TASK_MARKS = {
  excluded:
    '読む人が画面で、自分のためだけに付ける印。AI が付けると、済んでいないことが済んだように見える',
};
const requestable = { requestable: true } as const;

const coverage: Record<string, Coverage> = {
  announcement: requestable,
  recordUsage: HUMAN_ACTIVITY,
  'notes.linkCards': {
    excluded: '画面が本文のリンクをカードにするのに使う。URL は get_note の本文で読める',
  },
  'notes.recordView': HUMAN_ACTIVITY,
  'notes.taskMarks': OWN_TASK_MARKS,
  'notes.changeTaskMarks': OWN_TASK_MARKS,
  'me.unreadCount': { excluded: 'トップの切り替えに出す数。中身は list_notes の unread で読める' },
  'me.readBatches.create': READ_BY_HUMAN,
  'me.readBatches.delete': READ_BY_HUMAN,
  'notes.takeOver': requestable,
  'notes.purge': requestable,
  'me.update': requestable,
  'me.avatar.set': requestable,
  'me.avatar.delete': requestable,
  'me.pickNotes': requestable,
  'me.recentReaders': {
    excluded: '画面で前と同じ人を選ぶ候補。中身は get_draft の readers で読める',
  },
  'me.exportZip': requestable,
  'me.tokens.list': requestable,
  'me.tokens.create': requestable,
  'me.tokens.revoke': requestable,
  'me.tokens.writes': requestable,
  'me.tokens.revert': requestable,
  'operationRequests.operations': {
    tool: 'list_requestable_operations',
    calls: [{ operation: 'notes.purge' }],
  },
  'operationRequests.create': {
    tool: 'request_operation',
    calls: [{ operation: 'me.tokens.revoke', input: { tokenId: id } }],
  },
  'operationRequests.get': { tool: 'get_operation_request', calls: [{ id }] },
  'operationRequests.cancel': { tool: 'cancel_operation_request', calls: [{ id }] },
  'operationRequests.waiting': {
    excluded:
      '本人の画面が、ほかのトークンの分も含めて知らせる。依頼した AI は、作った依頼の ID で読む',
  },
  'operationRequests.review': { excluded: '本人の画面が、実行する前に確かめる中身を読む' },
  'operationRequests.approve': { excluded: '本人が画面で確かめて実行する。AI にはさせない' },
  'notes.exportZip': requestable,
  'admin.notes.get': requestable,
  'admin.users.list': requestable,
  'admin.users.update': requestable,
  'admin.users.approve': requestable,
  'admin.users.reject': requestable,
  'admin.users.disable': requestable,
  'admin.users.enable': requestable,
  'admin.users.revokeAccess': requestable,
  'admin.users.transferPreview': requestable,
  'admin.users.transferNotes': requestable,
  'admin.settings.get': requestable,
  'admin.settings.update': requestable,
  'admin.loginSettings.get': requestable,
  'admin.loginSettings.update': requestable,
  'admin.mailSettings.get': requestable,
  'admin.mailSettings.update': requestable,
  'admin.mailSettings.test': requestable,
  'admin.ssoSettings.get': requestable,
  'admin.ssoSettings.update': requestable,
  'admin.ssoSettings.check': requestable,
  'admin.semanticSearchSettings.get': requestable,
  'admin.semanticSearchSettings.update': requestable,
  'admin.semanticSearchSettings.check': requestable,
  'admin.announcement.get': requestable,
  'admin.announcement.update': requestable,
  'admin.siteGuide.get': requestable,
  'admin.siteGuide.update': requestable,
  'admin.usageRecords.get': requestable,
  'admin.usageRecords.update': requestable,
  'admin.mailTemplates.list': requestable,
  'admin.mailTemplates.update': requestable,
  'admin.mailTemplates.preview': requestable,
  'admin.attachments.usage': requestable,
  'admin.version': requestable,
  'admin.deliveries.get': requestable,
  'admin.deliveries.retry': requestable,
  'admin.semanticIndex.get': requestable,
  'admin.semanticIndex.retry': requestable,
  'admin.webhooks.list': requestable,
  'admin.webhooks.create': requestable,
  'admin.webhooks.delete': requestable,
  'admin.webhooks.retry': requestable,
  'admin.webhooks.rotateSecret': requestable,
  'admin.auditLogs': requestable,
  health: { excluded: '監視が使う。MCP につながれば、動いていると分かる' },
  readiness: { excluded: '監視が使う。MCP につながれば、動いていると分かる' },
  'notes.list': {
    tool: 'list_notes',
    calls: [
      {
        state: 'published',
        scope: 'bookmarks',
        author: 'bob',
        tag: '障害',
        updatedSince: '2026-12-01T00:00:00.000Z',
        muted: 'hide',
        unread: 'only',
        aiGenerated: 'hide',
        ...page,
      },
    ],
  },
  'notes.get': {
    tool: 'get_note',
    calls: [{ id, format: 'markdown', heading: '手順' }],
  },
  'notes.getMarkdown': {
    excluded: 'create_download_url の path にこのパスを渡し、ファイルとして受け取る',
  },
  'notes.getDraft': { tool: 'get_draft', calls: [{ id }] },
  'notes.getDraftSections': { tool: 'get_draft_section', calls: [{ id, heading: '手順' }] },
  'notes.getDraftRelations': { tool: 'get_draft_relations', calls: [{ id }] },
  'notes.listHiddenRelations': { tool: 'list_hidden_relations', calls: [{ id }] },
  'notes.changeDraftRelations': {
    tool: 'change_note_relations',
    calls: [
      {
        id,
        version: 4,
        add: [
          {
            kind: 'exception_to',
            condition: 'push 済みのとき',
            source: { heading: '手順', evidence: '一' },
            target: { noteId: id, revision: 2, heading: null, evidence: '二' },
          },
        ],
        remove: [id],
      },
    ],
    renamed: { 'if-match': 'version' },
  },
  'notes.editDraft': {
    tool: 'edit_draft',
    calls: [{ id, version: 4, heading: '手順', oldText: '一', newText: '二' }],
    renamed: { 'if-match': 'version' },
  },
  'suggestions.create': {
    tool: 'create_suggestion',
    calls: [
      {
        id,
        version: 4,
        heading: '手順',
        original: '一',
        replacement: '二',
        reason: '重なっている',
        category: 'typo',
        priority: 'low',
        evidence: '用語集',
      },
    ],
    renamed: { 'if-match': 'version' },
  },
  'suggestions.createRelation': {
    tool: 'create_relation_suggestion',
    calls: [
      {
        id,
        version: 4,
        kind: 'exception_to',
        condition: '共有しているとき',
        source: { heading: null, evidence: '一' },
        target: { noteId: id, revision: 1, evidence: '二' },
        reason: '条件が違う',
      },
    ],
    renamed: { 'if-match': 'version' },
  },
  'suggestions.list': { tool: 'list_suggestions', calls: [{ id, status: 'all' }] },
  'suggestions.withdraw': { tool: 'withdraw_suggestion', calls: [{ id, suggestionId: id }] },
  'suggestions.apply': DECIDED_BY_WRITER,
  'suggestions.close': DECIDED_BY_WRITER,
  'readerSuggestions.create': SENT_BY_READER,
  'readerSuggestions.list': SENT_BY_READER,
  'readerSuggestions.withdraw': SENT_BY_READER,
  'reviews.start': ASKED_BY_WRITER,
  'reviews.latest': ASKED_BY_WRITER,
  'reviews.cancel': ASKED_BY_WRITER,
  'peerReviews.request': PEER_REVIEW_BY_WRITER,
  'peerReviews.list': PEER_REVIEW_BY_WRITER,
  'peerReviews.diff': PEER_REVIEW_BY_WRITER,
  'peerReviews.cancel': PEER_REVIEW_BY_WRITER,
  'peerReviews.received': PEER_REVIEW_LATER,
  'peerReviews.read': PEER_REVIEW_LATER,
  'peerReviews.diffBetween': PEER_REVIEW_LATER,
  'peerReviews.suggest': PEER_REVIEW_LATER,
  'peerReviews.withdraw': PEER_REVIEW_LATER,
  'peerReviews.confirm': {
    excluded:
      '読んで確かめたことを、本人が示す操作。request_operation での依頼は、MCP に対応するプルリクエストで足す',
  },
  'notes.insights': { tool: 'get_note_insights', calls: [{ id }] },
  'notes.backlinks': { tool: 'get_backlinks', calls: [{ id }] },
  'notes.connections': {
    tool: 'get_note_connections',
    calls: [
      {
        id,
        revision: 3,
        heading: '手順',
        limit: 7,
        relationKinds: ['exception_to'],
        direction: 'incoming',
      },
    ],
  },
  'notes.titleCandidates': { tool: 'find_notes_by_title', calls: [{ titles: ['手順'] }] },
  'notes.linkPreviews': { tool: 'get_note_previews', calls: [{ ids: [id] }] },
  'notes.like': changes('change_like', 'like_note', { id }),
  'notes.unlike': changes('change_like', 'unlike_note', { id }),
  'notes.bookmark': changes('mark_note', 'bookmark', {
    id,
    bookId: '01936f0e-0000-7000-8000-000000000002',
  }),
  'notes.reviewBookmark': {
    tool: 'review_bookmark',
    calls: [{ id, revision: 3, bookmarkedAt: '2026-12-01T00:00:00.000Z' }],
  },
  'notes.unbookmark': changes('mark_note', 'unbookmark', { id }),
  'notes.mute': changes('mark_note', 'mute', { id }),
  'notes.unmute': changes('mark_note', 'unmute', { id }),
  'notes.pin': changes('mark_note', 'pin', { id }),
  'notes.unpin': changes('mark_note', 'unpin', { id }),
  'notes.hideRelation': changes('change_received_relation', 'hide', { id, relationId: 'r-1' }),
  'notes.showRelation': changes('change_received_relation', 'show', { id, relationId: 'r-1' }),
  'notes.changeStatus': {
    tool: 'change_note_status',
    calls: [
      {
        id,
        status: 'outdated',
        successorId: '01936f0e-0000-7000-8000-000000000002',
        expectedSuccessorId: '01936f0e-0000-7000-8000-000000000003',
        successorRevision: 3,
      },
    ],
  },
  'notes.create': {
    tool: 'create_note',
    calls: [
      {
        title: '手順',
        dailyDate: '2026-12-30',
        tags: ['障害'],
        emoji: '📝',
        aiGenerated: true,
        markdown: '本文',
        visibility: 'private',
        idempotencyKey: 'key-1',
      },
    ],
    renamed: { 'idempotency-key': 'idempotencyKey' },
    lacks: {
      sourceId:
        '書く画面の「別の下書きに残す」が、手元の本文のもとのノートを伝える値。AI は自分で書いた本文を送る',
    },
  },
  'notes.update': {
    tool: 'update_note',
    calls: [
      {
        id,
        version: 7,
        title: '手順',
        tags: ['障害'],
        emoji: '📝',
        aiGenerated: true,
        markdown: '本文',
      },
    ],
    renamed: { 'if-match': 'version' },
  },
  'notes.publish': {
    tool: 'publish_note',
    calls: [
      {
        id,
        version: 7,
        visibility: 'restricted',
        publishedRevision: 3,
        readers: ['bob'],
        coEditors: ['carol'],
        relationIds: ['r-1'],
        audience: { visibility: 'public' },
        clearOutdated: true,
        expectedSuccessorId: '01936f0e-0000-7000-8000-000000000003',
      },
    ],
    renamed: { 'if-match': 'version' },
    requestable: true,
    lacks: { confirmSecrets: CONFIRMED_ON_SCREEN },
  },
  'notes.changeVisibility': {
    tool: 'change_note_visibility',
    calls: [
      {
        id,
        visibility: 'restricted',
        readers: ['bob'],
        publishedRevision: 3,
        expectedCommentVersion: 'v-1',
        confirmed: { visibility: 'public', readers: [], coEditors: ['carol'] },
      },
    ],
    requestable: true,
    lacks: { confirmSecrets: CONFIRMED_ON_SCREEN, markdown: BODY_IN_DRAFT },
  },
  'notes.addReader': {
    ...changes('change_note_people', 'add_reader', { id, handle: 'bob', publishedRevision: 3 }),
    requestable: true,
    lacks: { confirmSecrets: CONFIRMED_ON_SCREEN, markdown: BODY_IN_DRAFT },
  },
  'notes.removeReader': {
    ...changes('change_note_people', 'remove_reader', { id, handle: 'bob' }),
    lacks: { markdown: BODY_IN_DRAFT },
  },
  'notes.addCoEditor': {
    ...changes('change_note_people', 'add_co_editor', { id, handle: 'bob' }),
    lacks: { markdown: BODY_IN_DRAFT },
  },
  'notes.removeCoEditor': {
    ...changes('change_note_people', 'remove_co_editor', { id, handle: 'bob' }),
    lacks: { markdown: BODY_IN_DRAFT },
  },
  'notes.changeAcceptsComments': {
    tool: 'change_accepts_comments',
    calls: [{ id, acceptsComments: false }],
  },
  'notes.duplicate': {
    excluded:
      'get_draft で読んだ内容を create_note で下書きにすれば、同じ内容の下書きができる。引き継げないのは書いた人の記録だけで、共同編集者が入れた画像と添付がもとのノートを完全に消したあとに開けなくなり、共同編集者が書いた内部リンクを自分が書いたものとして扱う',
  },
  'notes.trash': {
    tool: 'trash_note',
    calls: [{ id, version: 3, publishedRevision: 2, trashScope: 'a'.repeat(64) }],
    renamed: { 'if-match': 'version' },
  },
  'notes.restore': {
    tool: 'restore_note',
    calls: [{ id, trashGeneration: 2, dailyDate: '2026-12-30' }],
    lacks: { markdown: BODY_IN_DRAFT },
  },
  'notes.listTrash': { tool: 'list_trash', calls: [{}] },
  'revisions.list': { tool: 'list_revisions', calls: [{ id }] },
  'revisions.get': [
    {
      tool: 'get_revision',
      calls: [{ id, number: 7 }],
      lacks: { diff: 'get_revision_diff で読む', render: QUOTE_HTML, html: QUOTE_HTML },
    },
    {
      tool: 'get_revision_diff',
      calls: [{ id, from: 4, to: 7 }],
      renamed: { number: 'to', diff: 'from' },
      lacks: { markdown: 'get_revision で読む', render: QUOTE_HTML, html: QUOTE_HTML },
    },
  ],
  'revisions.restore': {
    tool: 'restore_revision',
    calls: [{ id, number: 7, version: 3 }],
    renamed: { 'if-match': 'version' },
    lacks: { markdown: 'get_revision の本文と同じ' },
  },
  'comments.list': { tool: 'list_comments', calls: [{ id, ...page }] },
  'comments.create': {
    tool: 'create_comment',
    calls: [
      {
        id,
        body: '確かめた',
        parentId: 'c-1',
        quote: { exact: '手順', prefix: '前', suffix: '後', revision: 3 },
        idempotencyKey: 'key-1',
      },
    ],
    renamed: { 'idempotency-key': 'idempotencyKey' },
    lacks: { html: 'body と同じ中身' },
  },
  'comments.update': {
    tool: 'update_comment',
    calls: [{ id, body: '直した', baseVersion: 3 }],
    lacks: { html: 'body と同じ中身' },
  },
  'comments.delete': {
    tool: 'delete_comment',
    calls: [{ id, version: 3 }],
    renamed: { 'if-match': 'version' },
  },
  'comments.like': changes('change_like', 'like_comment', { id }),
  'comments.unlike': changes('change_like', 'unlike_comment', { id }),
  'attachments.upload': { excluded: SAME_AS_TOOL },
  'attachments.editing': {
    excluded:
      '書く画面が画像を編集し直すのに使う。もとの画像にはぼかす前の文字が残るので、AI には渡さない',
  },
  'attachments.createUploadUrl': { tool: 'create_attachment_upload_url', calls: [{}] },
  'attachments.uploadToUrl': { excluded: SAME_AS_TOOL },
  'attachments.get': { tool: 'get_attachment_details', calls: [{ id }] },
  'attachments.text': {
    tool: 'get_attachment',
    calls: [{ id, offset: 5, limit: 7 }],
    unpromised:
      '画像には structuredContent を付けないので、結果の形を約束できない。中身は mcp.test.ts で確かめる',
  },
  'books.list': {
    tool: 'list_books',
    calls: [{ q: '障害', match: 'literal', author: 'bob', note: id, ...page }],
  },
  'books.get': { tool: 'get_book', calls: [{ id }] },
  'books.reads': {
    excluded:
      '本人が画面で読んだ印。本の目次の画面だけで使い、ノートの中身は get_book と get_note で読める',
  },
  'books.create': {
    tool: 'create_book',
    calls: [
      { ...bookFields, noteIds: [id], idempotencyKey: 'key-1' },
      { title: '本', outline: [{ kind: 'note', id }], idempotencyKey: 'key-1' },
    ],
    renamed: { 'idempotency-key': 'idempotencyKey' },
  },
  'books.update': {
    tool: 'update_book',
    calls: [
      { id, version: 7, ...bookFields, noteIds: [id] },
      { id, version: 7, outline: [{ kind: 'note', id }] },
    ],
    renamed: { 'if-match': 'version' },
  },
  'books.delete': {
    tool: 'delete_book',
    calls: [{ id, version: 7 }],
    renamed: { 'if-match': 'version' },
  },
  'tags.list': { tool: 'list_tags', calls: [{ author: 'bob' }] },
  'tags.follow': changes('change_tag_follow', 'follow', { tag: '障害' }),
  'tags.unfollow': changes('change_tag_follow', 'unfollow', { tag: '障害' }),
  'tags.mute': changes('change_tag_follow', 'mute', { tag: '障害' }),
  'tags.unmute': changes('change_tag_follow', 'unmute', { tag: '障害' }),
  createDownloadUrl: {
    tool: 'create_download_url',
    calls: [{ path: '/files/f-1/a.pdf?variant=cover' }],
  },
  downloadFromUrl: { excluded: SAME_AS_TOOL },
  preview: {
    tool: 'preview_markdown',
    calls: [{ markdown: '# 手順', idPrefix: 'p', publicLinks: true, sourceId: id }],
  },
  search: {
    tool: 'search_notes',
    calls: [
      {
        q: '障害',
        match: 'partial',
        author: 'bob',
        tag: '手順',
        target: 'title',
        period: '7d',
        sort: 'updated',
        scope: 'bookmarks',
        aiGenerated: 'hide',
        ...page,
      },
    ],
  },
  changes: { tool: 'list_changes', calls: [page] },
  feed: { tool: 'list_feed', calls: [{ ...page, muted: 'hide', aiGenerated: 'hide' }] },
  'notifications.list': {
    tool: 'list_notifications',
    calls: [{ ...page, unread: 'true', comments: 'true' }],
  },
  'notifications.count': { tool: 'count_notifications', calls: [{}] },
  'notifications.seen': { tool: 'see_notifications', calls: [{ through: id, followedThrough: 9 }] },
  'notifications.read': {
    tool: 'read_notifications',
    calls: [
      { notificationId: id },
      { noteId: id },
      { commentIds: [id] },
      { through: id, followedThrough: 9 },
    ],
  },
  'manual.list': { tool: 'list_manual', calls: [{ q: 'MCP', match: 'literal', locale: 'en' }] },
  'manual.get': {
    tool: 'get_manual_page',
    calls: [{ slug: 'mcp', locale: 'en', includeHtml: true }],
    own: ['includeHtml'],
  },
  siteGuide: {
    tool: 'get_site_guide',
    calls: [{ locale: 'en', includeHtml: true }],
    own: ['includeHtml'],
  },
  'usage.metrics': { tool: 'list_usage_metrics', calls: [{}] },
  'usage.series': {
    tool: 'get_usage_series',
    calls: [{ metric: 'publishers', unit: 'week', ...range }],
  },
  'usage.distribution': { tool: 'get_usage_distribution', calls: [range] },
  'usage.people': { tool: 'get_usage_people', calls: [range] },
  'usage.retention': { tool: 'get_usage_retention', calls: [{}] },
  'usage.searches': { tool: 'list_usage_searches', calls: [{ ...range, limit: 7 }] },
  'usage.reading': { tool: 'get_usage_reading', calls: [range] },
  'usage.writing': { tool: 'get_usage_writing', calls: [range] },
  'usage.content': { tool: 'list_usage_content', calls: [{ ...range, limit: 7, compare: 'true' }] },
  usageRecordSettings: { excluded: '画面が、閲覧の記録を送るかを決めるために読む' },
  'auth.methods': LOGIN_ON_SCREEN,
  'auth.requestCode': LOGIN_ON_SCREEN,
  'auth.login': LOGIN_ON_SCREEN,
  'auth.loginWithLink': LOGIN_ON_SCREEN,
  'auth.logout': requestable,
  'users.match': {
    excluded:
      '人が並べて貼り付けた名前を、画面で一度に選ぶための口。AI は list_users で 1 人ずつ確かめる',
  },
  'users.names': {
    excluded: '画面が本文の @ユーザー名 に名前を添えるための口。AI は get_user で 1 人ずつ読む',
  },
  'users.list': {
    tool: 'list_users',
    calls: [
      { q: 'ali', limit: 7 },
      { noteId: id, limit: 7 },
    ],
  },
  'users.get': { tool: 'get_user', calls: [{ handle: 'alice' }] },
  'users.commonGround': { tool: 'get_common_ground', calls: [{ handle: 'alice' }] },
  'users.follow': changes('change_user_follow', 'follow', { handle: 'bob' }),
  'users.unfollow': changes('change_user_follow', 'unfollow', { handle: 'bob' }),
  'users.mute': changes('change_user_follow', 'mute', { handle: 'bob' }),
  'users.unmute': changes('change_user_follow', 'unmute', { handle: 'bob' }),
  'authors.list': { tool: 'list_authors', calls: [{ q: 'ali', match: 'exact', limit: 7 }] },
  'me.get': { tool: 'get_me', calls: [{}] },
  'me.insights': { tool: 'get_my_insights', calls: [{}] },
  'me.yearReview': { tool: 'get_year_review', calls: [{ year: 2026 }] },
  'me.bookmarks': { tool: 'list_bookmarks', calls: [{ ...page, sort: 'updated' }] },
  'me.bookmarked': { tool: 'check_bookmarks', calls: [{ noteIds: [id] }] },
  'me.follows.list': { tool: 'list_follows', calls: [{}] },
  'me.follows.notes': { tool: 'list_followed_notes', calls: [{ ...page, aiGenerated: 'hide' }] },
  'me.drafts': {
    tool: 'list_drafts',
    calls: [{ ...page, q: '手順', match: 'partial', state: 'unpublished' }],
  },
  'me.notes.list': {
    tool: 'list_my_notes',
    calls: [
      {
        ...page,
        q: '手順',
        match: 'partial',
        state: 'changed',
        tag: '障害',
        title: '題',
        dailyDate: '2026-12-01',
      },
    ],
  },
  'me.notes.counts': { tool: 'count_my_notes', calls: [{}] },
  'me.tasks': { tool: 'list_open_tasks', calls: [{ ...page, tag: '障害', assignee: 'me' }] },
};

type FieldSchema = {
  properties?: Record<string, FieldSchema>;
  enum?: unknown[];
  anyOf?: FieldSchema[];
  oneOf?: FieldSchema[];
  allOf?: FieldSchema[];
};

/** スキーマの一番外の項目の名前。決まった値から選ぶ項目は、「名前=値」も並べる。どれか 1 つの形（union）なら、どの形の項目も集める */
const fieldsOf = (schema: FieldSchema | undefined): string[] => [
  ...Object.entries(schema?.properties ?? {}).flatMap(([name, { enum: values = [] }]) => [
    name,
    ...values.map((value) => `${name}=${value}`),
  ]),
  ...[...(schema?.anyOf ?? []), ...(schema?.oneOf ?? []), ...(schema?.allOf ?? [])].flatMap(
    fieldsOf,
  ),
];

const jsonSchema = (schema: unknown, io: 'input' | 'output') =>
  schema === undefined
    ? undefined
    : (z.toJSONSchema(schema as z.ZodType, { io, unrepresentable: 'any' }) as FieldSchema);

/** 操作の入力の項目。REST で params・query・headers・body に分かれている項目は、中の項目を並べる */
const inputFieldsOf = (schema: FieldSchema | undefined) =>
  fieldsOf(schema).flatMap((field) =>
    ['params', 'query', 'headers', 'body'].includes(field)
      ? fieldsOf(schema?.properties?.[field])
      : [field],
  );

/** 値の中の、文字・数・真偽の一覧。If-Match の "7" のように、送るときに文字になるものがあるので、文字にそろえる */
const leavesOf = (value: unknown): string[] =>
  value instanceof Date
    ? [value.toISOString()]
    : value === null || typeof value !== 'object'
      ? [String(value)]
      : Object.values(value).flatMap(leavesOf);

/** 仕様書に載る操作。名前は契約の道を . でつないだもの */
const operations = new Map<string, { auth: OperationAuth; input: string[]; output: string[] }>();
traverseContractProcedures({ path: [], router: documented }, ({ contract: procedure, path }) => {
  const { meta, inputSchema, outputSchema } = procedure['~orpc'];
  operations.set(path.join('.'), {
    auth: (meta as { auth: OperationAuth }).auth,
    input: inputFieldsOf(jsonSchema(inputSchema, 'input')),
    output: fieldsOf(jsonSchema(outputSchema, 'output')),
  });
});

const tools = Object.entries(coverage).flatMap(([operation, entry]) =>
  (Array.isArray(entry) ? entry : 'tool' in entry ? [entry] : []).map((tool) => ({
    operation,
    ...tool,
  })),
);

/** 手続きを呼ばれた操作と入力の記録に替えた router で MCP の入口を作る。手続きは必ず CALLED のエラーで終わる */
function setup() {
  const called: { operation: string; input: unknown }[] = [];
  const router: Record<string, unknown> = {};
  traverseContractProcedures({ path: [], router: contract }, ({ contract: procedure, path }) => {
    let at = router;
    for (const key of path.slice(0, -1)) {
      at[key] ??= {};
      at = at[key] as Record<string, unknown>;
    }
    at[path.at(-1) ?? ''] = implement(procedure).handler(({ input }) => {
      called.push({ operation: path.join('.'), input });
      throw new ORPCError('CALLED');
    });
  });
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const endpoint = mcpEndpoint(router as Router<typeof contract, RequestContext>, {
    tokens,
    clock: { now: () => new Date('2026-12-31T10:00:00+09:00') },
    webOrigin: 'https://knowledge.example.com',
    readImage: async () => null,
  });
  const connect = async (scopes: TokenScope[]) => {
    const secret = `secret-${scopes.join()}`;
    const user = users.insert({ handle: `u${called.length}`, displayName: 'alice', role: 'admin' });
    tokens.insert({ secret, userId: user, scopes, expiresAt: null, revokedAt: null });
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
        requestInit: { headers: { authorization: `Bearer ${secret}` } },
        fetch: async (url, init) => endpoint(new Request(url, init)),
      }),
    );
    return client;
  };
  return { connect, called };
}

/** ノートを書けない権限で使えるが、何かを作るか変える操作 */
const WRITES_WITHOUT_WRITING_NOTES = [
  'suggestions.create',
  'suggestions.createRelation',
  'suggestions.withdraw',
  'createDownloadUrl',
  'operationRequests.create',
  'operationRequests.cancel',
];

const everything: TokenScope[] = ['notes:write', 'notes:suggest', 'usage:read'];

const scopeOf = (operation: string) => {
  const auth = operations.get(operation)?.auth;
  if (auth === undefined || !('scope' in auth)) {
    throw new Error(`${operation} はトークンで呼べない`);
  }
  return auth.scope;
};

describe('API と MCP の対応表', () => {
  it('依頼できる操作は、契約の一覧と同じ', () => {
    const marked = Object.keys(coverage).filter((name) => 'requestable' in (coverage[name] ?? {}));
    expect(marked.toSorted()).toEqual(requestableOperation.options.toSorted());
  });

  it('画面サーバーか書き手の PC のプログラムだけが使う操作のほかは、どれも対応を決めてある', () => {
    const needed = [...operations]
      .filter(([, { auth }]) => !['webServer', 'reviewGrant'].includes(auth.kind))
      .map(([name]) => name);
    expect(Object.keys(coverage).toSorted()).toEqual(needed.toSorted());
  });

  it.each([
    [['notes:read']],
    [['notes:suggest']],
    [['notes:draft']],
    [['notes:write']],
    [['usage:read']],
    [['notes:read', 'usage:read']],
    [everything],
  ] as [TokenScope[]][])(
    '%s のトークンには、その権限で使えるツールだけを並べる',
    async (scopes) => {
      const { tools: listed } = await (await setup().connect(scopes)).listTools();
      const usable = tools.filter(({ operation }) => {
        const scope = scopeOf(operation);
        return scope === null || hasScope(scopes, scope);
      });
      expect(listed.map(({ name }) => name).toSorted()).toEqual(
        [...new Set(usable.map(({ tool }) => tool))].toSorted(),
      );
    },
  );

  it('読むだけの操作のツールにだけ、読み取り専用の印を付ける', async () => {
    const { tools: listed } = await (await setup().connect(everything)).listTools();
    for (const { tool, operation } of tools) {
      const scope = scopeOf(operation);
      expect(listed.find(({ name }) => name === tool)?.annotations?.readOnlyHint, tool).toBe(
        // 権限と合わないのは、下書きを書く権限が要るが何も保存しないものと、ノートを書けない権限で URL・依頼・修正提案を作るもの
        operation === 'preview' ||
          (!WRITES_WITHOUT_WRITING_NOTES.includes(operation) &&
            ['notes:read', 'notes:suggest', 'usage:read', null].includes(scope)),
      );
    }
  });

  it('書き込みのツールは知らない引数を断り、下書きのほかは、本人が頼んだときだけ使うよう伝える', async () => {
    const { tools: listed } = await (await setup().connect(everything)).listTools();
    const writes = listed.filter(({ annotations }) => annotations?.readOnlyHint === false);
    const names = (picked: typeof listed) => picked.map(({ name }) => name).toSorted();
    // 捨てて実行すると、頼まれたのと違う書き込みになる
    expect(names(writes.filter((tool) => tool.inputSchema.additionalProperties !== false))).toEqual(
      [],
    );
    // 下書きと添付は公開するまで本人のもの。見直しと既読は、本人が見たと言ったときに使うよう別の言い方で伝える。
    // 修正提案の取り下げは、自分が間違えて出した案を片付けるだけ
    expect(
      names(writes.filter(({ description }) => !description?.includes('本人が頼んだときだけ使う'))),
    ).toEqual([
      'cancel_operation_request',
      'create_attachment_upload_url',
      'create_download_url',
      'create_note',
      'edit_draft',
      'read_notifications',
      'restore_revision',
      'review_bookmark',
      'see_notifications',
      'update_note',
      'withdraw_suggestion',
    ]);
  });

  // 捨てて実行すると、AI は送った値で確かめられたと思い込む
  it('操作をまとめたツールは、選んだ action で使わない引数を断り、何も呼ばない', async () => {
    const s = setup();
    const client = await s.connect(everything);
    const refused: string[] = [];
    for (const { tool, action, calls } of tools) {
      if (action === undefined) continue;
      const own = new Set(calls.flatMap(Object.keys));
      const others = tools
        .filter((other) => other.tool === tool)
        .flatMap((other) => other.calls.flatMap(Object.entries))
        .filter(([name]) => !own.has(name));
      for (const [name, value] of others) {
        const result = await client.callTool({
          name: tool,
          arguments: { ...calls[0], action, [name]: value },
        });
        expect(result.isError, `${tool} ${action} ${name}`).toBe(true);
        expect(JSON.stringify(result.content)).toContain(`${action} では ${name} を使わない`);
        refused.push(`${action} ${name}`);
      }
    }
    expect(s.called).toEqual([]);
    expect(refused.toSorted()).toEqual([
      'add_co_editor publishedRevision',
      'mute bookId',
      'pin bookId',
      'remove_co_editor publishedRevision',
      'remove_reader publishedRevision',
      'unbookmark bookId',
      'unmute bookId',
      'unpin bookId',
    ]);
  });

  it.each(tools)(
    '$tool は $operation を呼び、引数がすべて届く',
    async ({ tool, operation, action, calls, renamed = {}, own = [], lacks = {}, unpromised }) => {
      const s = setup();
      const client = await s.connect(everything);
      const sentTo = (args: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(args).filter(([name]) => !own.includes(name)));
      for (const args of calls) {
        const result = await client.callTool({ name: tool, arguments: { ...args, action } });
        expect(JSON.stringify(result.content)).toContain('CALLED');
        const call = s.called.at(-1);
        expect(call?.operation).toBe(operation);
        expect(leavesOf(call?.input)).toEqual(expect.arrayContaining(leavesOf(sentTo(args))));
      }

      const listed = (await client.listTools()).tools.find(({ name }) => name === tool);
      const sent = fieldsOf(listed?.inputSchema as FieldSchema);
      const examples = tools.filter((other) => other.tool === tool);
      expect(
        [...new Set(examples.flatMap((other) => other.calls.flatMap(Object.keys)))].toSorted(),
      ).toEqual(sent.filter((field) => !field.includes('=') && field !== 'action').toSorted());
      expect(sent.filter((field) => field.startsWith('action=')).toSorted()).toEqual(
        examples
          .flatMap((other) => (other.action === undefined ? [] : [`action=${other.action}`]))
          .toSorted(),
      );
      const { input = [], output = [] } = operations.get(operation) ?? {};
      expect(listed?.outputSchema === undefined).toBe(unpromised !== undefined);
      const returned =
        unpromised === undefined ? fieldsOf(listed?.outputSchema as FieldSchema) : output;
      expect(
        [
          ...new Set([
            ...input.filter((field) => !sent.includes(renamed[field] ?? field)),
            ...output.filter((field) => !returned.includes(field)),
          ]),
        ].toSorted(),
      ).toEqual(Object.keys(lacks).toSorted());
    },
  );
});
