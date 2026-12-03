const tokenStore = require('../token-store');

const fs = require('fs');
const path = require('path');

describe("Token-Store", () => {

  it('does not find token and throws error', () => {
    spyOn(fs, 'readFileSync').and.throwError(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    expect(() => tokenStore.get(null)).toThrowMatching(
      (error) => error.message === 'No token found.' && error.code === 'TOKEN_NOT_FOUND'
    );
  });

  it('throws a read error when the token file holds invalid JSON', () => {
    spyOn(fs, 'readFileSync').and.returnValue('{"success": tr');

    expect(() => tokenStore.get('myCustomToken.json')).toThrowMatching(
      (error) => error.message.startsWith('Failed to read token from myCustomToken.json') && error.code !== 'TOKEN_NOT_FOUND'
    );
  });

  it('throws a read error with the original cause when the token file is unreadable', () => {
    const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    spyOn(fs, 'readFileSync').and.throwError(eacces);

    expect(() => tokenStore.get('myCustomToken.json')).toThrowMatching(
      (error) => error.message.startsWith('Failed to read token from myCustomToken.json') && error.code !== 'TOKEN_NOT_FOUND' && error.cause === eacces
    );
  });

  it('gets token from default path in storage', () => {
    spyOn(fs, 'readFileSync').and.returnValue('{"success": true}');

    const result = tokenStore.get(null);

    expect(fs.readFileSync).toHaveBeenCalledOnceWith(path.resolve(process.cwd(), "token.json"));
    expect(result).toEqual({success: true});
  });

  it('gets token from storage', () => {
    spyOn(fs, 'readFileSync').and.returnValue('{"success": true}');

    tokenStore.get('myCustomToken.json');

    expect(fs.readFileSync).toHaveBeenCalledOnceWith("myCustomToken.json");
  });

  it('saves token in default path storage', () => {
    spyOn(fs, 'writeFileSync').and.callFake(() => {});
    spyOn(fs, 'chmodSync').and.callFake(() => {});
    spyOn(path, 'resolve').and.returnValue('myCustomToken.json');

    tokenStore.store({success: true}, null);

    expect(fs.writeFileSync).toHaveBeenCalledOnceWith('myCustomToken.json', '{"success":true}', { mode: 0o600 });
    expect(fs.chmodSync).toHaveBeenCalledOnceWith('myCustomToken.json', 0o600);
    expect(path.resolve).toHaveBeenCalledOnceWith(jasmine.any(String), 'token.json');
  });

  it('saves token in storage', () => {
    spyOn(fs, 'writeFileSync').and.callFake(() => {});
    spyOn(fs, 'chmodSync').and.callFake(() => {});

    tokenStore.store({success: true}, 'myCustomToken.json');

    expect(fs.writeFileSync).toHaveBeenCalledOnceWith('myCustomToken.json', '{"success":true}', { mode: 0o600 });
    expect(fs.chmodSync).toHaveBeenCalledOnceWith('myCustomToken.json', 0o600);
  });

  // Issue #143: token can be an object, not just a path
  describe('object token support (issue #143)', () => {
    it('get() returns token object as-is when passed an object', () => {
      const tokenObject = { access_token: 'abc123', refresh_token: 'xyz789' };
      spyOn(fs, 'readFileSync');

      const result = tokenStore.get(tokenObject);

      expect(fs.readFileSync).not.toHaveBeenCalled();
      expect(result).toEqual(tokenObject);
    });

    it('store() does not write to filesystem when token_path is an object', () => {
      const tokenObject = { access_token: 'abc123', refresh_token: 'xyz789' };
      const newToken = { access_token: 'new123', refresh_token: 'xyz789' };
      spyOn(fs, 'writeFileSync');

      tokenStore.store(newToken, tokenObject);

      expect(fs.writeFileSync).not.toHaveBeenCalled();
    });
  });
});
