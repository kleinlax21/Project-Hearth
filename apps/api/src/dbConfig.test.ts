import { describe, it, expect, beforeEach, afterEach } from 'vitest';

const originalEnv = {
  nodeEnv: process.env.NODE_ENV,
  dbUrl: process.env.DATABASE_URL,
  dbTestUrl: process.env.DATABASE_TEST_URL,
};

function cleanEnv() {
  delete process.env.NODE_ENV;
  delete process.env.DATABASE_URL;
  delete process.env.DATABASE_TEST_URL;
}

function restoreEnv() {
  if (originalEnv.nodeEnv !== undefined) process.env.NODE_ENV = originalEnv.nodeEnv;
  else delete process.env.NODE_ENV;
  if (originalEnv.dbUrl !== undefined) process.env.DATABASE_URL = originalEnv.dbUrl;
  else delete process.env.DATABASE_URL;
  if (originalEnv.dbTestUrl !== undefined) process.env.DATABASE_TEST_URL = originalEnv.dbTestUrl;
  else delete process.env.DATABASE_TEST_URL;
}

describe('Database Configuration', () => {
  beforeEach(() => cleanEnv());
  afterEach(() => restoreEnv());

  describe('getDatabaseUrl', () => {
    it('returns development URL by default', () => {
      const { getDatabaseUrl } = require('@hearth/db/dbConfig');
      const url = getDatabaseUrl();
      expect(url).toContain('hearth_dev');
      expect(url).toContain('5432');
    });

    it('returns DATABASE_URL when set', () => {
      process.env.DATABASE_URL = 'postgresql://custom:pass@localhost:5433/custom_db';
      const { getDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(getDatabaseUrl()).toBe('postgresql://custom:pass@localhost:5433/custom_db');
    });
  });

  describe('getTestDatabaseUrl', () => {
    it('returns test URL when NODE_ENV=test', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = 'postgresql://hearth@127.0.0.1:5433/hearth_test';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(getTestDatabaseUrl()).toBe('postgresql://hearth@127.0.0.1:5433/hearth_test');
    });

    it('throws when NODE_ENV is not test', () => {
      delete process.env.NODE_ENV;
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getTestDatabaseUrl()).toThrow(/NODE_ENV=test/);
    });

    it('throws when DATABASE_TEST_URL is missing', () => {
      process.env.NODE_ENV = 'test';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getTestDatabaseUrl()).toThrow(/DATABASE_TEST_URL is required/);
    });
  });

  describe('Test isolation validation', () => {
    it('rejects development database in test mode', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = 'postgresql://hearth@127.0.0.1:5432/hearth_dev';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getTestDatabaseUrl()).toThrow(/development database/);
    });

    it('rejects empty DATABASE_TEST_URL in test mode', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = '';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getTestDatabaseUrl()).toThrow(/DATABASE_TEST_URL is required/);
    });

    it('rejects conflicting environment variables', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = 'postgresql://hearth@127.0.0.1:5433/hearth_dev';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getTestDatabaseUrl()).toThrow(/development database/);
    });

    it('rejects malformed database connection strings', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = 'not-a-valid-url';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getTestDatabaseUrl()).toThrow(/unknown database|expected "hearth_test"/);
    });
  });

  describe('Production mode', () => {
    it('throws when DATABASE_URL is missing in production', () => {
      process.env.NODE_ENV = 'production';
      const { getDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getDatabaseUrl()).toThrow(/DATABASE_URL is required in production/);
    });

    it('accepts explicit DATABASE_URL in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.DATABASE_URL = 'postgresql://prod:pass@prod-db:5432/hearth_prod';
      const { getDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(getDatabaseUrl()).toBe('postgresql://prod:pass@prod-db:5432/hearth_prod');
    });
  });

  describe('Correct database selection', () => {
    it('selects test database when NODE_ENV=test', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = 'postgresql://hearth@127.0.0.1:5433/hearth_test';
      const { getDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(getDatabaseUrl()).toContain('hearth_test');
    });

    it('selects test database URL for automated tests', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = 'postgresql://hearth@127.0.0.1:5433/hearth_test';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      const url = getTestDatabaseUrl();
      expect(url).toContain('hearth_test');
      expect(url).not.toContain('hearth_dev');
    });

    it('rejects unsafe test targets', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_TEST_URL = 'postgresql://hearth@127.0.0.1:5433/hearth';
      const { getTestDatabaseUrl, resetConfigForTesting } = require('@hearth/db/dbConfig');
      resetConfigForTesting();
      expect(() => getTestDatabaseUrl()).toThrow(/default database/);
    });
  });

  describe('isTestEnvironment', () => {
    it('returns true when NODE_ENV=test', () => {
      process.env.NODE_ENV = 'test';
      const { isTestEnvironment } = require('@hearth/db/dbConfig');
      expect(isTestEnvironment()).toBe(true);
    });

    it('returns false when NODE_ENV is not test', () => {
      delete process.env.NODE_ENV;
      const { isTestEnvironment } = require('@hearth/db/dbConfig');
      expect(isTestEnvironment()).toBe(false);
    });
  });
});
