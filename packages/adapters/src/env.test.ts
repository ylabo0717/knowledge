import { describe, expect, it } from 'vitest';
import { semanticSearchFromEnv } from './embedding/tei.js';
import {
  databaseUrlFromEnv,
  loginSettingsFromEnv,
  outboundPolicyFromEnv,
  webOriginFromEnv,
} from './env.js';
import { mailServerFromEnv } from './mail/smtp.js';
import { officeConverterUrlFromEnv } from './office/gotenberg.js';
import { ssoServerFromEnv } from './sso/oidc.js';
import { s3ConfigFromEnv } from './storage/s3.js';

/** 正しい設定 */
const valid = {
  DATABASE_URL: 'postgres://knowledge:himitsu@postgres:5432/knowledge',
  SMTP_URL: 'smtps://user:himitsu@mail.example.com:465',
  MAIL_FROM: 'Knowledge <knowledge@example.com>',
  WEB_ORIGIN: 'https://knowledge.example.com',
  EMBEDDING_URL: 'http://tei:8080',
  EMBEDDING_MODEL: 'm',
  EMBEDDING_MODEL_REVISION: 'r',
  EMBEDDING_MIN_SIMILARITY: '0.82',
  OFFICE_CONVERTER_URL: 'http://gotenberg:3000',
  S3_BUCKET: 'knowledge',
  S3_REGION: 'us-east-1',
  S3_ENDPOINT: 'http://versitygw:7070',
  OIDC_ISSUER: 'https://idp.example.com/tenant/v2.0',
  OIDC_CLIENT_ID: 'id',
  OIDC_CLIENT_SECRET: 'secret',
};
type Env = Record<string, string>;

/** 変数の名前と、それを読む関数 */
const readers: [name: keyof typeof valid, read: (env: Env) => unknown][] = [
  ['DATABASE_URL', databaseUrlFromEnv],
  ['SMTP_URL', mailServerFromEnv],
  ['WEB_ORIGIN', webOriginFromEnv],
  ['OIDC_ISSUER', ssoServerFromEnv],
  ['EMBEDDING_URL', semanticSearchFromEnv],
  ['OFFICE_CONVERTER_URL', officeConverterUrlFromEnv],
  ['S3_ENDPOINT', s3ConfigFromEnv],
];

describe('環境変数の設定', () => {
  it('正しい値は、そのまま読む', () => {
    expect(databaseUrlFromEnv(valid)).toBe(valid.DATABASE_URL);
    const api = 'postgres://knowledge_api:himitsu@postgres:5432/knowledge';
    expect(databaseUrlFromEnv({ ...valid, API_DATABASE_URL: api }, 'API_DATABASE_URL')).toBe(api);
    expect(() => databaseUrlFromEnv(valid, 'API_DATABASE_URL')).toThrow(/^API_DATABASE_URL /);
    expect(mailServerFromEnv(valid)).toEqual({
      connection: {
        url: valid.SMTP_URL,
        from: { address: 'knowledge@example.com', name: 'Knowledge' },
      },
      settings: {
        host: 'mail.example.com',
        port: 465,
        security: 'tls',
        username: 'user',
        fromAddress: 'knowledge@example.com',
        fromName: 'Knowledge',
      },
    });
    expect(
      mailServerFromEnv({ ...valid, SMTP_URL: 'smtp://a%40b:p@mail?requireTLS=true' })?.settings,
    ).toMatchObject({ port: 587, security: 'starttls', username: 'a@b' });
    expect(mailServerFromEnv({ ...valid, SMTP_URL: '' })).toBeNull();
    expect(webOriginFromEnv({ WEB_ORIGIN: `${valid.WEB_ORIGIN}/` })).toBe(valid.WEB_ORIGIN);
    expect(ssoServerFromEnv(valid)?.connection.issuer).toBe(valid.OIDC_ISSUER);
    expect(semanticSearchFromEnv(valid)?.url).toBe(valid.EMBEDDING_URL);
    expect(officeConverterUrlFromEnv(valid)).toBe(valid.OFFICE_CONVERTER_URL);
    expect(s3ConfigFromEnv(valid).endpoint).toBe(valid.S3_ENDPOINT);
  });

  it.each(['postgresql://knowledge:himitsu@postgres/knowledge'])(
    'DATABASE_URL は %s の形でもよい',
    (url) => {
      expect(databaseUrlFromEnv({ DATABASE_URL: url })).toBe(url);
    },
  );

  it.each([
    ['knowledge@example.com', ''],
    ['"社内, ナレッジ" <knowledge@example.com>', '社内, ナレッジ'],
  ])('MAIL_FROM は %s の形でもよい', (from, name) => {
    expect(mailServerFromEnv({ ...valid, MAIL_FROM: from })?.connection.from).toEqual({
      address: 'knowledge@example.com',
      name,
    });
  });

  const wrong = [
    ['スキームがない', 'user:himitsu@host:465'],
    ['ホストの名前だけ', 'himitsu.example.com'],
    ['スキームが違う', 'ftp://user:himitsu@host'],
    ['スラッシュがない', 'smtp:himitsu.example.com'],
    ['ユーザー名に % をそのまま書いた', 'smtps://us%er:himitsu@host:465'],
    ['パスワードの記号をそのまま書いた', 'smtps://user:himitsu/x@host:465'],
  ] as const;
  it.each(
    readers.flatMap(([name, read]) => wrong.map(([how, value]) => ({ name, read, how, value }))),
  )('$name を読めなければ（$how）、名前だけを書いた失敗で起動を止める', ({ name, read, value }) => {
    const failure = (() => {
      try {
        read({ ...valid, [name]: value });
      } catch (error) {
        return error;
      }
    })();
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain(name);
    expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).not.toContain('himitsu');
  });

  it.each(['Knowledge', 'knowledge.example.com', 'Knowledge <knowledge>'])(
    'MAIL_FROM にアドレスがなければ（%s）、起動を止める',
    (from) => {
      expect(() => mailServerFromEnv({ ...valid, MAIL_FROM: from })).toThrow('MAIL_FROM');
    },
  );

  it.each([
    ['DATABASE_URL', databaseUrlFromEnv],
    ['MAIL_FROM', mailServerFromEnv],
    ['WEB_ORIGIN', webOriginFromEnv],
    ['OFFICE_CONVERTER_URL', officeConverterUrlFromEnv],
    ['S3_BUCKET', s3ConfigFromEnv],
  ] as const)('%s がなければ、名前を書いた失敗で起動を止める', (name, read) => {
    expect(() => read({ ...valid, [name]: '' })).toThrow(`${name} が設定されていません`);
  });
});

describe('loginSettingsFromEnv', () => {
  it('書いた項目だけを返す。空の項目は管理画面で決めるので省く', () => {
    expect(loginSettingsFromEnv({})).toEqual({});
    expect(loginSettingsFromEnv({ LOGIN_EMAIL_DOMAINS: ' ', LOGIN_REQUIRE_APPROVAL: '' })).toEqual(
      {},
    );
    expect(
      loginSettingsFromEnv({
        LOGIN_EMAIL_DOMAINS: 'Example.com, b.example',
        LOGIN_REQUIRE_APPROVAL: 'false',
      }),
    ).toEqual({ emailDomains: ['example.com', 'b.example'], requireApproval: false });
  });

  it('ドメインの先頭の @ と重なりを除き、形の違うものは断る', () => {
    expect(loginSettingsFromEnv({ LOGIN_EMAIL_DOMAINS: '@example.com,example.com' })).toEqual({
      emailDomains: ['example.com'],
    });
    expect(() => loginSettingsFromEnv({ LOGIN_EMAIL_DOMAINS: 'example.com,corp' })).toThrow(
      'LOGIN_EMAIL_DOMAINS の「corp」',
    );
  });

  it('true と false のほかは、書き間違いとみなして断る', () => {
    expect(() => loginSettingsFromEnv({ LOGIN_REQUIRE_APPROVAL: 'yes' })).toThrow(
      'LOGIN_REQUIRE_APPROVAL は true か false',
    );
  });
});

describe('OUTBOUND_ALLOWED_HOSTS', () => {
  const allows = (hosts: string, url: string) =>
    outboundPolicyFromEnv({ OUTBOUND_ALLOWED_HOSTS: hosts }).allows(url);

  it('空なら、どこへでも送れる', () => {
    for (const hosts of ['', ' ']) expect(allows(hosts, 'https://a.example.com/')).toBe(true);
    expect(outboundPolicyFromEnv({}).allows('https://a.example.com/')).toBe(true);
  });

  it.each([
    'https://search.example.com/hooks?key=1',
    'http://search.example.com:8080/',
    'https://SEARCH.example.com/',
    'http://10.0.0.5:8080/',
    'http://[fd00::5]/',
    'https://検索.example.com/',
  ])('書いたホストの %s へは送れる', (url) => {
    expect(allows('Search.example.com, 10.0.0.5,fd00:0::5，検索.example.com', url)).toBe(true);
  });

  it.each([
    'https://example.com/',
    'https://a.search.example.com/',
    'https://search.example.com.evil.example/',
    'https://evil.example/search.example.com',
    'http://10.0.0.50/',
  ])('書いていない %s へは送れない', (url) => {
    expect(allows('search.example.com,10.0.0.5', url)).toBe(false);
  });

  it('日本語の名前は、Punycode で書いても許す', () => {
    expect(allows('xn--f4v204b.example.com', 'https://検索.example.com/')).toBe(true);
  });

  it('none と書くと、どこへも送れない', () => {
    expect(allows('none', 'https://search.example.com/')).toBe(false);
  });

  it('区切りだけなら、限りを外さずに起動を止める', () => {
    expect(() => outboundPolicyFromEnv({ OUTBOUND_ALLOWED_HOSTS: ' , ' })).toThrow(
      /^OUTBOUND_ALLOWED_HOSTS /,
    );
  });

  it.each([
    'https://search.example.com',
    'search.example.com:80',
    'search.example.com:8443',
    '[::1]:80',
    'search.example.com/hooks',
    '*.example.com',
    'a b',
    'user@search.example.com',
    'b.example.com;c.example.com',
    'b.example.com、c.example.com',
    'b.example.com|c.example.com',
    'b.example.com。c.example.com',
    'b.example.com・c.example.com',
    '192.168.010.1',
    '192.168.1',
    '0x0a.0.0.1',
    '256.1.1.1',
    'b.example.com\tc.example.com',
    'b.example.com\nc.example.com',
    "'b.example.com'",
  ])('ホストの名前でない「%s」があれば、起動を止める', (written) => {
    expect(() => allows(`a.example.com,${written}`, 'https://a.example.com/')).toThrow(
      /^OUTBOUND_ALLOWED_HOSTS /,
    );
  });
});
