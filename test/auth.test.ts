import test from 'node:test';
import assert from 'node:assert/strict';
import { isFamilySearchLogin } from '../src/auth.ts';

test('автовход ограничен штатными HTTPS-формами FamilySearch',()=>{
  assert.ok(isFamilySearchLogin('https://ident.familysearch.org/login'));
  assert.ok(isFamilySearchLogin('https://ident.familysearch.org/en/identity/login/'));
  assert.ok(isFamilySearchLogin('https://ident.familysearch.org/identity/login/'));
  assert.ok(isFamilySearchLogin('https://www.familysearch.org/auth/familysearch/login'));
  for(const value of [
    'http://ident.familysearch.org/login',
    'https://ident.familysearch.org.test.invalid/login',
    'https://www.familysearch.org:123/auth/familysearch/login',
    'https://user@ident.familysearch.org/login',
    'https://www.familysearch.org/en/',
    'https://www.familysearch.org/auth/another-provider/login',
  ]) assert.equal(isFamilySearchLogin(value),false,value);
});
