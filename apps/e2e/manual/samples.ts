/** 管理者のアドレスは環境変数で決まる（.env.example） */
const [admin = ''] = (process.env.ADMIN_EMAILS ?? '').split(',');

/**
 * 承認を待つ人。名前はまだ決めていない。承認も却下も次に撮るときに元へ戻せず、待ったまま残るので、
 * どの言語でも同じ人にして、待っている人が 1 人だけの写真にする
 */
export const newcomer = { address: 'yuki.mori@example.com' };

/** 画像に写る人とノート。どれも作り話 */
export const samples = {
  ja: {
    reader: { name: '佐藤 花子', address: 'sato.hanako@example.com' },
    writer: { name: '田中 健', address: 'tanaka.ken@example.com' },
    member: { name: '高橋 直美', address: 'takahashi.naomi@example.com' },
    admin: { name: '鈴木 一郎', address: admin },
    notes: [
      {
        title: '議事録の書き方',
        emoji: '🗒️',
        markdown: '決まったことを先に書きます。',
        tags: ['会議'],
      },
      {
        title: 'はじめて参加する人へ',
        emoji: '👋',
        markdown: '最初の 1 週間でやることをまとめました。',
        tags: ['案内'],
      },
      {
        title: '問い合わせに早く答えるコツ',
        emoji: '💡',
        markdown:
          'よくある質問への答えを、ノートにまとめておくと早く返せます。\n\n## 手順\n\n1. 届いた質問を種類ごとに分けます。\n2. 種類ごとに答えの例を書きます。',
        tags: ['問い合わせ', 'コツ'],
      },
    ],
    /** 3 つめのノートが見つかる言葉 */
    word: '問い合わせ',
    practice: { title: '練習のノート', body: 'はじめて書いたノートです。' },
    article: {
      title: '会議室の予約のしかた',
      tag: '案内',
      lead: '会議室は、予約の画面から取ります。',
      list: ['日時を選びます。', '部屋を選びます。', '予約を押します。'],
      added: '使わなくなったら、早めに取り消します。',
      markdown:
        '## 予約する前に\n\n- 人数を確認します。\n- 使う道具を確認します。\n\n## 部屋の一覧\n\n| 部屋 | 人数 |\n| --- | --- |\n| 大会議室 | 20 人 |\n| 小会議室 | 6 人 |',
      link: {
        title: '短い会議の進め方',
        description: '始める前に決めておくことと、時間どおりに終えるための工夫を紹介します。',
      },
    },
    /** 編集画面の書き方のページで、本文に入れるもの */
    writing: {
      list: '## 予約する前に\n\n- 人数を確認します。\n- 会議室の設備を確認します。\n\n## 予約する\n\n1. 会議室を選びます。\n2. 時間を選びます。\n\n## 使い終わったら\n\n会議室の電気を消します。',
      find: '会議室',
      replace: 'ミーティングルーム',
      cells: [
        ['部屋', '人数', '設備'],
        ['大会議室', '20 人', 'プロジェクター'],
        ['小会議室', '6 人', 'モニター'],
      ],
      blocks:
        ':::message\n予約は 2 週間前からできます。\n:::\n\n:::message alert\n飲食はできません。\n:::\n\n:::details 予約を取り消すには\n予約の画面で「取り消す」を押します。\n:::',
      code: '```ts:rate.ts\nconst used = 15;\nconst rate = used / 20;\n```\n\n利用率は $r = u / n$ で求めます。\n\n$$\nr = \\frac{15}{20} = 0.75\n$$\n\n集計は週に 1 回です[^1]。\n\n[^1]: 毎週月曜の朝に集計します。',
      mermaid:
        '```mermaid\nflowchart TD\n  A[空きを確認] --> B{空いている?}\n  B -->|はい| C[予約する]\n  B -->|いいえ| D[別の時間を探す]\n```',
      shapes: { first: '申し込み', second: '確認' },
      imageText: 'ここを押す',
    },
    comments: {
      question: '種類は、いくつくらいに分けるとよいですか？',
      welcome: '分からないところがあれば、ここで聞いてください。',
    },
    /** 3 つめのノートの手順の 1 つめへの、読者の修正提案 */
    edit: {
      replacement: '届いた質問を、内容の種類ごとに分けます。',
      reason: '何の種類かが分かると、初めての人も迷いません。',
    },
    /** ほかの人のノート（target）と、その例外を書いた自分のノート（source） */
    relation: {
      target: {
        title: '直前のコミットを取り消す',
        heading: '取り消す',
        evidence: 'git reset で直前のコミットを取り消します。',
      },
      source: {
        title: 'push 済みのコミットを取り消す',
        heading: '打ち消す',
        evidence: 'git revert で、変更を打ち消すコミットを作ります。',
      },
      condition: '共有ブランチに push 済みのとき',
    },
    book: 'はじめての仕事の進め方',
    token: 'Claude Code（自分の PC）',
    /** 下書きと、AI の修正提案 */
    review: {
      heading: '予約する前に',
      markdown:
        '会議室はは、予約の画面から取ります。\n\n使う人数を、なるべく早めに確認をしておきます。',
      token: 'Claude Code（点検用）',
      instruction: '会議室を初めて使う人が読みます。',
      edits: [
        {
          original: '会議室はは',
          replacement: '会議室は',
          reason: '「は」が重なっています。',
          category: 'typo',
          priority: 'high',
        },
        {
          original: '確認をしておきます',
          replacement: '確認します',
          reason: '短くすると、することがはっきりします。',
          category: 'readability',
          priority: 'low',
        },
      ],
    },
  },
  en: {
    reader: { name: 'Emma Clark', address: 'emma.clark@example.com' },
    writer: { name: 'Liam Reed', address: 'liam.reed@example.com' },
    member: { name: 'Olivia Brown', address: 'olivia.brown@example.com' },
    admin: { name: 'Noah Hill', address: admin },
    notes: [
      {
        title: 'How to write meeting notes',
        emoji: '🗒️',
        markdown: 'Start with what was decided.',
        tags: ['meetings'],
      },
      {
        title: 'Welcome, newcomers',
        emoji: '👋',
        markdown: 'What to do in your first week.',
        tags: ['guide'],
      },
      {
        title: 'Answer questions faster',
        emoji: '💡',
        markdown:
          'Keep answers to common questions in a note, and you can reply right away.\n\n## Steps\n\n1. Sort the questions you get by type.\n2. Write a sample answer for each type.',
        tags: ['support', 'tips'],
      },
    ],
    word: 'questions',
    practice: { title: 'Practice note', body: 'This is the first note I wrote.' },
    article: {
      title: 'How to book a meeting room',
      tag: 'guide',
      lead: 'Book meeting rooms from the booking page.',
      list: ['Choose a date and time.', 'Choose a room.', 'Select Book.'],
      added: "Cancel early if you don't need the room anymore.",
      markdown:
        '## Before you book\n\n- Check how many people will come.\n- Check what equipment you need.\n\n## Rooms\n\n| Room | People |\n| --- | --- |\n| Large room | 20 |\n| Small room | 6 |',
      link: {
        title: 'How to run a short meeting',
        description: 'What to decide before you start, and how to finish on time.',
      },
    },
    writing: {
      list: '## Before you book\n\n- Check how many people will come.\n- Check what the room has.\n\n## Book it\n\n1. Choose a room.\n2. Choose a time.\n\n## When you finish\n\nTurn off the lights in the room.',
      find: 'room',
      replace: 'space',
      cells: [
        ['Room', 'People', 'Equipment'],
        ['Large room', '20', 'Projector'],
        ['Small room', '6', 'Monitor'],
      ],
      blocks:
        ':::message\nYou can book up to two weeks ahead.\n:::\n\n:::message alert\nNo food or drinks.\n:::\n\n:::details How to cancel a booking\nSelect Cancel on the booking page.\n:::',
      code: '```ts:rate.ts\nconst used = 15;\nconst rate = used / 20;\n```\n\nThe usage rate is $r = u / n$.\n\n$$\nr = \\frac{15}{20} = 0.75\n$$\n\nWe count once a week[^1].\n\n[^1]: Every Monday morning.',
      mermaid:
        '```mermaid\nflowchart TD\n  A[Check the calendar] --> B{Is it free?}\n  B -->|Yes| C[Book it]\n  B -->|No| D[Find another time]\n```',
      shapes: { first: 'Request', second: 'Review' },
      imageText: 'Select this',
    },
    comments: {
      question: 'How many types do you usually sort them into?',
      welcome: 'If anything is unclear, ask here.',
    },
    edit: {
      replacement: 'Sort the questions you get by topic.',
      reason: '“Type” could mean several things.',
    },
    relation: {
      target: {
        title: 'Undo the last commit',
        heading: 'Undo it',
        evidence: 'Undo the last commit with git reset.',
      },
      source: {
        title: 'Undo a pushed commit',
        heading: 'Revert it',
        evidence: 'Use git revert to create a commit that undoes the change.',
      },
      condition: 'The commit is already on a shared branch',
    },
    book: 'Getting started at work',
    token: 'Claude Code (my PC)',
    review: {
      heading: 'Before you book',
      markdown:
        'You can book a a meeting room on the booking page.\n\nMake sure that you check how many people are coming.',
      token: 'Claude Code (reviewer)',
      instruction: 'The readers have never booked a room before.',
      edits: [
        {
          original: 'book a a meeting room',
          replacement: 'book a meeting room',
          reason: 'The word “a” is repeated.',
          category: 'typo',
          priority: 'high',
        },
        {
          original: 'Make sure that you check',
          replacement: 'Check',
          reason: 'Shorter and easier to follow.',
          category: 'readability',
          priority: 'low',
        },
      ],
    },
  },
};
