/**
 * Tests for the putChunk fix: always write chunkMeta, even for leaf nodes.
 *
 * Previously, putChunk only wrote chunkMeta when meta.length > 0. This made
 * "missing meta" ambiguous between "leaf node" and "corruption." Now meta
 * is always written, so missing meta reliably indicates corruption.
 *
 * These tests verify the new behavior and backwards compatibility with
 * old leaf nodes that were written without a meta entry.
 */
import {describe, expect, test} from 'vitest';
import {assert} from '../../../shared/src/asserts.ts';
import {deepFreeze} from '../frozen-json.ts';
import {assertHash, fakeHash, makeNewFakeHashFunction} from '../hash.ts';
import {TestMemStore} from '../kv/test-mem-store.ts';
import {withRead, withWrite} from '../with-transactions.ts';
import {Chunk} from './chunk.ts';
import {chunkDataKey, chunkMetaKey} from './key.ts';
import {ReadImpl, StoreImpl} from './store-impl.ts';

describe('putChunk always writes chunkMeta', () => {
  test('leaf nodes now have explicit chunkMeta entry (empty array)', async () => {
    const kv = new TestMemStore();
    const chunkHasher = makeNewFakeHashFunction();
    const store = new StoreImpl(kv, chunkHasher, assertHash);

    const leaf = new Chunk(fakeHash('leaf'), deepFreeze('data'), []);
    await withWrite(store, async w => {
      await w.putChunk(leaf);
      await w.setHead('main', leaf.hash);
    });

    // With the fix, even leaf nodes (no refs) have a chunkMeta entry.
    // Previously, chunkMeta was not written for leaf nodes.
    await withRead(kv, async kvr => {
      expect(await kvr.get(chunkDataKey(leaf.hash))).toBe('data');
      expect(await kvr.get(chunkMetaKey(leaf.hash))).toEqual([]);
    });
  });

  test('chunks with refs also have chunkMeta entry', async () => {
    const kv = new TestMemStore();
    const chunkHasher = makeNewFakeHashFunction();
    const store = new StoreImpl(kv, chunkHasher, assertHash);

    const child = new Chunk(fakeHash('c0'), deepFreeze('child'), []);
    const parent = new Chunk(fakeHash('p0'), deepFreeze('parent'), [
      child.hash,
    ]);
    await withWrite(store, async w => {
      await w.putChunk(child);
      await w.putChunk(parent);
      await w.setHead('main', parent.hash);
    });

    await withRead(kv, async kvr => {
      expect(await kvr.get(chunkDataKey(parent.hash))).toBe('parent');
      expect(await kvr.get(chunkMetaKey(parent.hash))).toEqual([child.hash]);
      expect(await kvr.get(chunkDataKey(child.hash))).toBe('child');
      expect(await kvr.get(chunkMetaKey(child.hash))).toEqual([]);
    });
  });

  test('getChunk correctly reads leaf nodes with explicit empty meta', async () => {
    const kv = new TestMemStore();
    const chunkHasher = makeNewFakeHashFunction();
    const store = new StoreImpl(kv, chunkHasher, assertHash);

    const leaf = new Chunk(fakeHash('leaf'), deepFreeze('data'), []);
    await withWrite(store, async w => {
      await w.putChunk(leaf);
      await w.setHead('main', leaf.hash);
    });

    await withRead(store, async r => {
      const chunk = await r.getChunk(leaf.hash);
      assert(chunk, 'Expected chunk to be defined');
      expect(chunk.data).toBe('data');
      expect(chunk.meta).toEqual([]);
    });
  });
});

describe('backwards compatibility: old leaf nodes without chunkMeta', () => {
  test('legacy leaf chunk (data but no meta) still reads as refs=[]', async () => {
    const kv = new TestMemStore();

    // Simulate an old-format leaf chunk: data exists but meta was never written.
    // This is how leaf nodes were stored before this fix.
    const hash = fakeHash('old');
    await withWrite(kv, async kvw => {
      await kvw.put(chunkDataKey(hash), 'old-data');
      // Intentionally NOT writing chunkMetaKey — simulates pre-fix behavior
    });

    // getChunk should still return the chunk with refs=[]
    await withRead(kv, async kvr => {
      const r = new ReadImpl(kvr, assertHash);
      const chunk = await r.getChunk(hash);
      assert(chunk, 'Expected chunk to be defined');
      expect(chunk.data).toBe('old-data');
      expect(chunk.meta).toEqual([]);
    });
  });
});
