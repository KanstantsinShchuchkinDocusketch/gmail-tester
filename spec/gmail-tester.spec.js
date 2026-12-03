const gmail = require('../gmail');
const gmailTester = require('../gmail-tester');

describe('Gmail Tester', () => {

  beforeEach(() => {
    spyOn(console, 'log');
    spyOn(gmail, 'authorize').and.returnValue(Promise.resolve({}));
  });

  // Issue #127: partial options used to drop the wait defaults and poll forever
  describe('check_inbox option defaults (issue #127)', () => {
    let delays;
    let now;

    beforeEach(() => {
      delays = [];
      now = 0;
      spyOn(Date, 'now').and.callFake(() => now);
      spyOn(global, 'setTimeout').and.callFake((fn, ms) => { delays.push(ms); now += ms; fn(); });
      spyOn(gmail, 'get_recent_email').and.returnValue(Promise.resolve([]));
    });

    it('stops after the default max wait when only filters are passed', async () => {
      const result = await gmailTester.check_inbox('cred_path', 'token_path', { to: 'user@example.com' });

      expect(result).toBeNull();
      expect(gmail.get_recent_email).toHaveBeenCalledTimes(2);
      expect(delays).toEqual([30000]);
    });

    it('uses the default poll interval when only max_wait_time_sec is passed', async () => {
      await gmailTester.check_inbox('cred_path', 'token_path', { to: 'user@example.com', max_wait_time_sec: 90 });

      expect(gmail.get_recent_email).toHaveBeenCalledTimes(4);
      expect(delays).toEqual([30000, 30000, 30000]);
    });

    it('ignores options explicitly set to undefined', async () => {
      await gmailTester.check_inbox('cred_path', 'token_path', { wait_time_sec: undefined, max_wait_time_sec: undefined });

      expect(gmail.get_recent_email).toHaveBeenCalledTimes(2);
    });

    it('keeps the default INBOX label', async () => {
      await gmailTester.check_inbox('cred_path', 'token_path', { to: 'user@example.com' });

      expect(gmail.get_recent_email).toHaveBeenCalledWith({}, 'to:"user@example.com"', 'INBOX');
    });

    it('shortens the last wait so the final check happens at the deadline', async () => {
      const result = await gmailTester.check_inbox('cred_path', 'token_path', { wait_time_sec: 20, max_wait_time_sec: 30 });

      expect(result).toBeNull();
      expect(gmail.get_recent_email).toHaveBeenCalledTimes(3);
      expect(delays).toEqual([20000, 10000]);
    });

    it('counts API latency against the wait budget', async () => {
      gmail.get_recent_email.and.callFake(() => { now += 5000; return Promise.resolve([]); });

      const result = await gmailTester.check_inbox('cred_path', 'token_path', { max_wait_time_sec: 60 });

      expect(result).toBeNull();
      expect(gmail.get_recent_email).toHaveBeenCalledTimes(3);
      expect(delays).toEqual([30000, 20000]);
    });

    it('resolves with the emails once a later check finds them', async () => {
      const found = { payload: { headers: [{ name: 'To', value: 'user@example.com' }] }, internalDate: '0' };
      gmail.get_recent_email.and.returnValues(Promise.resolve([]), Promise.resolve([found]));

      const result = await gmailTester.check_inbox('cred_path', 'token_path', { max_wait_time_sec: 90 });

      expect(result.length).toBe(1);
      expect(gmail.get_recent_email).toHaveBeenCalledTimes(2);
      expect(delays).toEqual([30000]);
    });

    [0, null, -1, 'abc'].forEach(value => {
      it(`rejects wait_time_sec ${JSON.stringify(value)} without calling the API`, async () => {
        await expectAsync(
          gmailTester.check_inbox('cred_path', 'token_path', { wait_time_sec: value })
        ).toBeRejectedWithError(TypeError, /wait_time_sec/);

        expect(gmail.authorize).not.toHaveBeenCalled();
        expect(gmail.get_recent_email).not.toHaveBeenCalled();
      });
    });

    [-1, 'abc', Infinity].forEach(value => {
      it(`rejects max_wait_time_sec ${String(value)} without calling the API`, async () => {
        await expectAsync(
          gmailTester.check_inbox('cred_path', 'token_path', { max_wait_time_sec: value })
        ).toBeRejectedWithError(TypeError, /max_wait_time_sec/);

        expect(gmail.get_recent_email).not.toHaveBeenCalled();
      });
    });

    it('accepts numeric strings for the wait options', async () => {
      await gmailTester.check_inbox('cred_path', 'token_path', { wait_time_sec: '10', max_wait_time_sec: '20' });

      expect(gmail.get_recent_email).toHaveBeenCalledTimes(3);
      expect(delays).toEqual([10000, 10000]);
    });

    it('accepts max_wait_time_sec 0 as a single check', async () => {
      const result = await gmailTester.check_inbox('cred_path', 'token_path', { max_wait_time_sec: 0 });

      expect(result).toBeNull();
      expect(gmail.get_recent_email).toHaveBeenCalledTimes(1);
      expect(delays).toEqual([]);
    });

    it('rejects non-object options instead of exiting the process', async () => {
      spyOn(process, 'exit');

      await expectAsync(
        gmailTester.check_inbox('cred_path', 'token_path', 'user@example.com')
      ).toBeRejectedWithError(TypeError, /options object/);

      expect(process.exit).not.toHaveBeenCalled();
      expect(gmail.get_recent_email).not.toHaveBeenCalled();
    });
  });

  describe('message parsing', () => {
    const message = (headers, payload = {}) => ({
      payload: {
        headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
        body: { size: 0 },
        mimeType: 'text/plain',
        ...payload
      },
      internalDate: '0'
    });

    it('returns empty values for a message without To, From, Subject or Delivered-To', async () => {
      spyOn(gmail, 'get_recent_email').and.returnValue(Promise.resolve([message({ Bcc: 'user@example.com' })]));

      const [email] = await gmailTester.get_messages('cred_path', 'token_path', {});

      expect(email.recipients).toEqual([]);
      expect(email.from).toBe('');
      expect(email.subject).toBe('');
      expect(email.receiver).toBe('');
    });

    it('keeps a quoted display name with a comma as one recipient', async () => {
      spyOn(gmail, 'get_recent_email').and.returnValue(Promise.resolve([
        message({ To: '"Doe, Jane" <jane@example.com>, bob@example.com' })
      ]));

      const [email] = await gmailTester.get_messages('cred_path', 'token_path', {});

      expect(email.recipients).toEqual(['"Doe, Jane" <jane@example.com>', 'bob@example.com']);
    });

    it('keeps escaped quotes inside a quoted display name as one recipient', async () => {
      spyOn(gmail, 'get_recent_email').and.returnValue(Promise.resolve([
        message({ To: '"Doe \\"JD John" <a@x.com>, b@x.com' })
      ]));

      const [email] = await gmailTester.get_messages('cred_path', 'token_path', {});

      expect(email.recipients).toEqual(['"Doe \\"JD John" <a@x.com>', 'b@x.com']);
    });

    it('splits recipients separated by a comma without a space', async () => {
      spyOn(gmail, 'get_recent_email').and.returnValue(Promise.resolve([
        message({ To: 'a@example.com,b@example.com' })
      ]));

      const [email] = await gmailTester.get_messages('cred_path', 'token_path', {});

      expect(email.recipients).toEqual(['a@example.com', 'b@example.com']);
    });

    it('handles a single-part empty payload without parts when include_body is set', async () => {
      spyOn(gmail, 'get_recent_email').and.returnValue(Promise.resolve([message({ To: 'user@example.com' })]));

      const [email] = await gmailTester.get_messages('cred_path', 'token_path', { include_body: true });

      expect(email.body).toEqual({ html: '', text: '' });
    });
  });

  describe('query building', () => {
    beforeEach(() => {
      spyOn(gmail, 'get_recent_email').and.returnValue(Promise.resolve([]));
    });

    it('rejects an invalid after date without calling the API', async () => {
      await expectAsync(
        gmailTester.get_messages('cred_path', 'token_path', { after: 'not a date' })
      ).toBeRejectedWithError(TypeError, /after/);

      expect(gmail.get_recent_email).not.toHaveBeenCalled();
    });

    it('rejects an invalid before date', async () => {
      await expectAsync(
        gmailTester.get_messages('cred_path', 'token_path', { before: new Date('nope') })
      ).toBeRejectedWithError(TypeError, /before/);
    });

    it('keeps the subject group balanced when the subject has parentheses', async () => {
      await gmailTester.get_messages('cred_path', 'token_path', { subject: 'Order (123) confirmed)' });

      expect(gmail.get_recent_email).toHaveBeenCalledWith({}, 'subject:(Order  123  confirmed )', undefined);
    });

    it('strips double quotes from to and from', async () => {
      await gmailTester.get_messages('cred_path', 'token_path', { to: 'user"@example.com', from: '"sender@example.com"' });

      expect(gmail.get_recent_email).toHaveBeenCalledWith({}, 'to:"user@example.com" from:"sender@example.com"', undefined);
    });
  });

  // Issue #102: errors used to be swallowed, resolving to undefined
  it('get_messages rejects when fetching fails', async () => {
    spyOn(gmail, 'get_recent_email').and.returnValue(Promise.reject(new Error('Login Required.')));

    await expectAsync(gmailTester.get_messages('cred_path', 'token_path', {})).toBeRejectedWithError('Login Required.');
  });

});
