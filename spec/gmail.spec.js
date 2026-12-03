const gmail = require('../gmail');
const tokenStore = require('../token-store');
const oauth2 = require('../libs/oauth2');

const google = require('@googleapis/gmail');

const fs = require('fs');

describe('Gmail', () => {

  const tokenNotFound = () => Object.assign(new Error('No token found.'), { code: 'TOKEN_NOT_FOUND' });

  const mockGmailClient = (list, get) => {
    spyOn(google, 'gmail').and.returnValue({
      users: {
        labels: {
          list: (params, cb) => cb(null, { data: { labels: [{ name: 'INBOX', id: 'INBOX' }] } })
        },
        messages: { list, get }
      }
    });
    spyOn(console, 'log');
  };

  it('authorize works with file paths', () => {
    const cred_file = '{"installed":{"client_secret":"client_secret","client_id":"client_id","redirect_uris":["redirect_uris"]}}';
    spyOn(fs, 'readFileSync').and.returnValue(Buffer.alloc(cred_file.length, cred_file));
    spyOn(tokenStore, 'get').and.returnValue('tokenfile');

    const oAuth2Spy = jasmine.createSpyObj('oAuth2', ['setCredentials'])
    spyOn(google.auth, 'OAuth2').and.returnValue(oAuth2Spy);

    const result = gmail.authorize('cred_path', 'token_path');

    expect(fs.readFileSync).toHaveBeenCalledOnceWith('cred_path');
    expect(tokenStore.get).toHaveBeenCalledOnceWith('token_path');
    expect(result).not.toBeNull();
    expect(oAuth2Spy.setCredentials).toHaveBeenCalledOnceWith('tokenfile');
  });

  it('authorize works with json objects', () => {
    const cred_obj = {"installed":{"client_secret":"client_secret","client_id":"client_id","redirect_uris":["redirect_uris"]}};
    spyOn(fs, 'readFileSync');
    spyOn(tokenStore, 'get');

    const oAuth2Spy = jasmine.createSpyObj('oAuth2', ['setCredentials'])
    spyOn(google.auth, 'OAuth2').and.returnValue(oAuth2Spy);

    const result = gmail.authorize(cred_obj, {myObj: true});

    expect(fs.readFileSync).not.toHaveBeenCalled();
    expect(tokenStore.get).not.toHaveBeenCalled();
    expect(result).not.toBeNull();
    expect(oAuth2Spy.setCredentials).toHaveBeenCalledOnceWith({myObj: true});
  });

  it('authorize accepts Web application credentials', () => {
    const cred_obj = {"web":{"client_secret":"web_secret","client_id":"web_id","redirect_uris":["http://localhost:32019"]}};
    spyOn(google.auth, 'OAuth2').and.returnValue(jasmine.createSpyObj('oAuth2', ['setCredentials']));

    gmail.authorize(cred_obj, {myObj: true});

    expect(google.auth.OAuth2).toHaveBeenCalledOnceWith('web_id', 'web_secret', 'http://localhost:32019');
  });

  it('authorize rejects credentials without an installed or web client', async () => {
    await expectAsync(gmail.authorize({"other": {}}, {myObj: true}))
      .toBeRejectedWithError(/expected an "installed" \(Desktop app\) or "web"/);
  });

  it('authorize passes custom port to authenticate when getting new token', async () => {
    const cred_obj = {"installed":{"client_secret":"client_secret","client_id":"client_id","redirect_uris":["redirect_uris"]}};

    const oAuth2Spy = jasmine.createSpyObj('oAuth2', ['setCredentials']);
    oAuth2Spy.credentials = { access_token: 'new_token' };

    spyOn(google.auth, 'OAuth2').and.returnValue(oAuth2Spy);
    spyOn(tokenStore, 'get').and.throwError(tokenNotFound());
    spyOn(oauth2, 'authenticate').and.returnValue(Promise.resolve(oAuth2Spy));
    spyOn(tokenStore, 'store');

    const customPort = 3000;
    await gmail.authorize(cred_obj, 'token_path', customPort);

    expect(oauth2.authenticate).toHaveBeenCalledWith(
      oAuth2Spy,
      ['https://mail.google.com/'],
      'token_path',
      customPort
    );
  });

  it('authorize uses default port 32019 when no port specified', async () => {
    const cred_obj = {"installed":{"client_secret":"client_secret","client_id":"client_id","redirect_uris":["redirect_uris"]}};

    const oAuth2Spy = jasmine.createSpyObj('oAuth2', ['setCredentials']);
    oAuth2Spy.credentials = { access_token: 'new_token' };

    spyOn(google.auth, 'OAuth2').and.returnValue(oAuth2Spy);
    spyOn(tokenStore, 'get').and.throwError(tokenNotFound());
    spyOn(oauth2, 'authenticate').and.returnValue(Promise.resolve(oAuth2Spy));
    spyOn(tokenStore, 'store');

    await gmail.authorize(cred_obj, 'token_path');

    expect(oauth2.authenticate).toHaveBeenCalledWith(
      oAuth2Spy,
      ['https://mail.google.com/'],
      'token_path',
      32019
    );
    expect(tokenStore.store).toHaveBeenCalledOnceWith({ access_token: 'new_token' }, 'token_path');
  });

  it('authorize rethrows token read errors other than a missing token without starting the browser flow', async () => {
    const cred_obj = {"installed":{"client_secret":"client_secret","client_id":"client_id","redirect_uris":["redirect_uris"]}};

    spyOn(google.auth, 'OAuth2').and.returnValue(jasmine.createSpyObj('oAuth2', ['setCredentials']));
    spyOn(tokenStore, 'get').and.throwError(new Error('EACCES: permission denied'));
    spyOn(oauth2, 'authenticate');
    spyOn(tokenStore, 'store');

    await expectAsync(gmail.authorize(cred_obj, 'token_path'))
      .toBeRejectedWithError('EACCES: permission denied');
    expect(oauth2.authenticate).not.toHaveBeenCalled();
    expect(tokenStore.store).not.toHaveBeenCalled();
  });

  // Gmail can return a page with a nextPageToken but no messages
  it('get_recent_email skips result pages that have no messages', async () => {
    const pages = {
      first: { messages: [{ id: 'a' }], nextPageToken: 'p2' },
      p2: { nextPageToken: 'p3' },
      p3: { messages: [{ id: 'b' }] }
    };
    mockGmailClient(
      params => Promise.resolve({ data: pages[params.pageToken || 'first'] }),
      params => Promise.resolve({ data: { id: params.id } })
    );

    const emails = await gmail.get_recent_email({}, '');

    expect(emails).toEqual([{ id: 'a' }, { id: 'b' }]);
  });

  it('get_recent_email rejects when a later result page fails', async () => {
    mockGmailClient(
      params => params.pageToken
        ? Promise.reject(new Error('page 2 failed'))
        : Promise.resolve({ data: { messages: [{ id: 'a' }], nextPageToken: 'p2' } }),
      params => Promise.resolve({ data: { id: params.id } })
    );

    await expectAsync(gmail.get_recent_email({}, '')).toBeRejectedWithError('page 2 failed');
  });

  it('get_recent_email rejects with a clear error for an unknown label', async () => {
    const list = jasmine.createSpy('list');
    mockGmailClient(list, jasmine.createSpy('get'));

    await expectAsync(gmail.get_recent_email({}, '', 'inbox')).toBeRejectedWithError('Label not found: inbox');
    expect(list).not.toHaveBeenCalled();
  });

  it('get_recent_email fetches at most 10 messages at a time and keeps their order', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => `m${i}`);
    let inFlight = 0;
    let maxInFlight = 0;
    const get = jasmine.createSpy('get').and.callFake(async params => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 25 - ids.indexOf(params.id)));
      inFlight--;
      return { data: { id: params.id } };
    });
    mockGmailClient(() => Promise.resolve({ data: { messages: ids.map(id => ({ id })) } }), get);

    const emails = await gmail.get_recent_email({}, '');

    expect(get).toHaveBeenCalledTimes(25);
    expect(maxInFlight).toBe(10);
    expect(emails).toEqual(ids.map(id => ({ id })));
  });

  describe('get_email_attachments', () => {
    let attachmentsGet;

    beforeEach(() => {
      attachmentsGet = jasmine.createSpy('attachments.get').and.callFake(params =>
        Promise.resolve({ data: { data: `data-${params.id}` } }));
      spyOn(google, 'gmail').and.returnValue({ users: { messages: { attachments: { get: attachmentsGet } } } });
    });

    it('finds attachments in nested parts', async () => {
      const email = {
        id: 'msg',
        payload: {
          mimeType: 'multipart/mixed', filename: '', body: { size: 0 },
          parts: [
            {
              mimeType: 'multipart/related', filename: '', body: { size: 0 },
              parts: [
                { mimeType: 'text/html', filename: '', body: { size: 10, data: 'html' } },
                { mimeType: 'image/png', filename: 'logo.png', body: { size: 100, attachmentId: 'img' } }
              ]
            },
            { mimeType: 'application/pdf', filename: 'doc.pdf', body: { size: 200, attachmentId: 'pdf' } }
          ]
        }
      };

      const attachments = await gmail.get_email_attachments({}, email);

      expect(attachments).toEqual([
        { data: 'data-img', filename: 'logo.png', mimeType: 'image/png' },
        { data: 'data-pdf', filename: 'doc.pdf', mimeType: 'application/pdf' }
      ]);
      expect(attachmentsGet).toHaveBeenCalledWith({ auth: {}, userId: 'me', messageId: 'msg', id: 'img' });
    });

    it('finds an attachment-only single-part payload', async () => {
      const email = {
        id: 'msg',
        payload: { mimeType: 'application/pdf', filename: 'doc.pdf', body: { size: 200, attachmentId: 'pdf' } }
      };

      const attachments = await gmail.get_email_attachments({}, email);

      expect(attachments).toEqual([{ data: 'data-pdf', filename: 'doc.pdf', mimeType: 'application/pdf' }]);
    });
  });

});
