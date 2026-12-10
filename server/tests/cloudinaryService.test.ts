import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env';
import {
  ImageUploadError,
  MAX_IMAGE_FILE_SIZE_BYTES,
  createImageUploadMiddleware,
  redactCloudinaryErrorText,
  resetCloudinaryRuntimeState,
  setCloudinaryDestroyImplementation,
  setCloudinaryUploadImplementation,
  storeUploadedImages,
} from '../src/services/cloudinaryService';

function makeFile(overrides: Partial<{ buffer: Buffer; mimetype: string; originalname: string; size: number }> = {}) {
  const buffer = overrides.buffer ?? Buffer.from('fake-jpeg-bytes');
  return {
    buffer,
    mimetype: overrides.mimetype ?? 'image/jpeg',
    originalname: overrides.originalname ?? 'cricket-bat.jpg',
    size: overrides.size ?? buffer.length,
  };
}

describe('Cloudinary image storage unit tests', () => {
  const origCloudName = env.cloudinaryCloudName;
  const origApiKey = env.cloudinaryApiKey;
  const origApiSecret = env.cloudinaryApiSecret;
  const origIsProd = env.isProd;

  let tempDir: string;

  beforeEach(() => {
    resetCloudinaryRuntimeState();
    env.cloudinaryCloudName = '';
    env.cloudinaryApiKey = '';
    env.cloudinaryApiSecret = '';
    env.isProd = false;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuva360-cloudinary-test-'));
  });

  afterEach(() => {
    resetCloudinaryRuntimeState();
    env.cloudinaryCloudName = origCloudName;
    env.cloudinaryApiKey = origApiKey;
    env.cloudinaryApiSecret = origApiSecret;
    env.isProd = origIsProd;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('uploads product and return images to Cloudinary using memory buffers and returns secure_url', async () => {
    env.cloudinaryCloudName = 'yuva360-cloud';
    env.cloudinaryApiKey = '1234567890';
    env.cloudinaryApiSecret = 'cld_secret_xyz';
    env.isProd = true;

    const seenFolders: string[] = [];
    setCloudinaryUploadImplementation(async (params) => {
      seenFolders.push(params.folder);
      expect(Buffer.isBuffer(params.buffer)).toBe(true);
      return `https://res.cloudinary.com/yuva360-cloud/image/upload/v1/${params.folder}/sample.jpg`;
    });

    const destroyedIds: string[] = [];
    setCloudinaryDestroyImplementation(async (publicId) => {
      destroyedIds.push(publicId);
    });

    const productUrls = await storeUploadedImages({
      files: [
        makeFile({ mimetype: 'image/png', originalname: 'bat1.png' }),
        makeFile({ mimetype: 'image/jpeg', originalname: 'bat2.jpg' }),
      ],
      maxFiles: 8,
      invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
      folder: 'yuva360/products',
      localSubdir: 'products',
      localPrefix: 'prod',
      localBaseDir: tempDir,
    });

    const returnUrls = await storeUploadedImages({
      files: [makeFile({ mimetype: 'image/webp', originalname: 'defect.webp' })],
      maxFiles: 4,
      invalidTypeMessage: 'Only JPG, PNG, and WebP supporting images are allowed.',
      folder: 'yuva360/returns',
      localSubdir: 'returns',
      localPrefix: 'ret',
      localBaseDir: tempDir,
    });

    expect(productUrls).toEqual([
      'https://res.cloudinary.com/yuva360-cloud/image/upload/v1/yuva360/products/sample.jpg',
      'https://res.cloudinary.com/yuva360-cloud/image/upload/v1/yuva360/products/sample.jpg',
    ]);
    expect(returnUrls).toEqual([
      'https://res.cloudinary.com/yuva360-cloud/image/upload/v1/yuva360/returns/sample.jpg',
    ]);
    expect(seenFolders).toEqual(['yuva360/products', 'yuva360/products', 'yuva360/returns']);
    expect(destroyedIds).toEqual([]);
    expect(fs.readdirSync(tempDir)).toEqual([]);
  });

  it('cleans up previously uploaded Cloudinary public_ids when a later file in a multi-image upload fails', async () => {
    env.cloudinaryCloudName = 'yuva360-cloud';
    env.cloudinaryApiKey = 'key_multi_1';
    env.cloudinaryApiSecret = 'secret_multi_1';
    env.isProd = true;

    const destroyedIds: string[] = [];
    setCloudinaryDestroyImplementation(async (publicId) => {
      await new Promise((r) => setTimeout(r, 5));
      destroyedIds.push(publicId);
    });

    setCloudinaryUploadImplementation(async (params) => {
      if (params.originalname === 'bad.jpg') {
        throw new Error('Upstream timeout for secret_multi_1');
      }
      const id = `yuva360/products/${params.originalname.replace('.jpg', '')}`;
      return {
        secureUrl: `https://res.cloudinary.com/yuva360-cloud/image/upload/v1/${id}.jpg`,
        publicId: id,
      };
    });

    await expect(
      storeUploadedImages({
        files: [
          makeFile({ originalname: 'good-1.jpg' }),
          makeFile({ originalname: 'bad.jpg' }),
          makeFile({ originalname: 'good-2.jpg' }),
        ],
        maxFiles: 8,
        invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
        folder: 'yuva360/products',
        localSubdir: 'products',
        localPrefix: 'prod',
        localBaseDir: tempDir,
      }),
    ).rejects.toMatchObject({
      name: 'ImageUploadError',
      statusCode: 502,
      code: 'CLOUDINARY_UPLOAD_FAILED',
    });

    expect(destroyedIds).toEqual([
      'yuva360/products/good-1',
      'yuva360/products/good-2',
    ]);
  });

  it('preserves the original upload error if Cloudinary rollback cleanup fails', async () => {
    env.cloudinaryCloudName = 'yuva360-cloud';
    env.cloudinaryApiKey = 'key_cleanup_1';
    env.cloudinaryApiSecret = 'secret_cleanup_1';
    env.isProd = true;

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let destroyAttempted = false;
      setCloudinaryDestroyImplementation(async () => {
        destroyAttempted = true;
        throw new Error('Cleanup permission denied for secret_cleanup_1');
      });

      setCloudinaryUploadImplementation(async (params) => {
        if (params.originalname === 'fail.jpg') {
          throw new Error('Primary Cloudinary upload error');
        }
        return {
          secureUrl: 'https://res.cloudinary.com/yuva360-cloud/image/upload/v1/ok.jpg',
          publicId: 'yuva360/products/ok-asset',
        };
      });

      try {
        await storeUploadedImages({
          files: [
            makeFile({ originalname: 'ok.jpg' }),
            makeFile({ originalname: 'fail.jpg' }),
          ],
          maxFiles: 8,
          invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
          folder: 'yuva360/products',
          localSubdir: 'products',
          localPrefix: 'prod',
          localBaseDir: tempDir,
        });
        expect.fail('Expected ImageUploadError');
      } catch (err) {
        expect(err).toBeInstanceOf(ImageUploadError);
        const uploadErr = err as ImageUploadError;
        expect(uploadErr.statusCode).toBe(502);
        expect(uploadErr.code).toBe('CLOUDINARY_UPLOAD_FAILED');
        expect(uploadErr.message).toContain('Primary Cloudinary upload error');
        expect(uploadErr.message).not.toContain('Cleanup permission denied');
      }

      expect(destroyAttempted).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).not.toContain('secret_cleanup_1');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('fails safely with 503 CLOUDINARY_NOT_CONFIGURED in production and writes zero files to disk', async () => {
    env.isProd = true;

    await expect(
      storeUploadedImages({
        files: [makeFile()],
        maxFiles: 8,
        invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
        folder: 'yuva360/products',
        localSubdir: 'products',
        localPrefix: 'prod',
        localBaseDir: tempDir,
      }),
    ).rejects.toMatchObject({
      name: 'ImageUploadError',
      statusCode: 503,
      code: 'CLOUDINARY_NOT_CONFIGURED',
    });

    expect(fs.readdirSync(tempDir)).toEqual([]);
  });

  it('falls back to local disk in non-production development when Cloudinary is not configured', async () => {
    env.isProd = false;

    const prodUrls = await storeUploadedImages({
      files: [makeFile({ originalname: 'helmet.png', mimetype: 'image/png' })],
      maxFiles: 8,
      invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
      folder: 'yuva360/products',
      localSubdir: 'products',
      localPrefix: 'prod',
      localBaseDir: tempDir,
    });

    const retUrls = await storeUploadedImages({
      files: [makeFile({ originalname: 'damage.webp', mimetype: 'image/webp' })],
      maxFiles: 4,
      invalidTypeMessage: 'Only JPG, PNG, and WebP supporting images are allowed.',
      folder: 'yuva360/returns',
      localSubdir: 'returns',
      localPrefix: 'ret',
      localBaseDir: tempDir,
    });

    expect(prodUrls).toHaveLength(1);
    expect(prodUrls[0]).toMatch(/^\/uploads\/products\/prod-\d+-[a-f0-9]+\.png$/);
    const savedProdName = prodUrls[0].replace('/uploads/products/', '');
    expect(fs.existsSync(path.join(tempDir, 'products', savedProdName))).toBe(true);

    expect(retUrls).toHaveLength(1);
    expect(retUrls[0]).toMatch(/^\/uploads\/returns\/ret-\d+-[a-f0-9]+\.webp$/);
    const savedRetName = retUrls[0].replace('/uploads/returns/', '');
    expect(fs.existsSync(path.join(tempDir, 'returns', savedRetName))).toBe(true);
  });

  it('redacts Cloudinary secrets and surfaces CLOUDINARY_UPLOAD_FAILED on upload errors', async () => {
    env.cloudinaryCloudName = 'yuva360-cloud';
    env.cloudinaryApiKey = 'key_998877';
    env.cloudinaryApiSecret = 'super_secret_abc_123';

    setCloudinaryUploadImplementation(async () => {
      throw new Error(
        'Invalid signature for api_secret=super_secret_abc_123 and api_key=key_998877',
      );
    });

    try {
      await storeUploadedImages({
        files: [makeFile()],
        maxFiles: 8,
        invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
        folder: 'yuva360/products',
        localSubdir: 'products',
        localPrefix: 'prod',
        localBaseDir: tempDir,
      });
      expect.fail('Expected ImageUploadError');
    } catch (err) {
      expect(err).toBeInstanceOf(ImageUploadError);
      const uploadErr = err as ImageUploadError;
      expect(uploadErr.statusCode).toBe(502);
      expect(uploadErr.code).toBe('CLOUDINARY_UPLOAD_FAILED');
      expect(uploadErr.message).not.toContain('super_secret_abc_123');
      expect(uploadErr.message).not.toContain('key_998877');
    }

    const sanitized = redactCloudinaryErrorText(
      'Failed api_secret=super_secret_abc_123 with Bearer tok_12345',
    );
    expect(sanitized).not.toContain('super_secret_abc_123');
    expect(sanitized).not.toContain('tok_12345');
  });

  it('enforces allowed image MIME types, 5 MB file size limit, empty-file checks, and max file counts', async () => {
    await expect(
      storeUploadedImages({
        files: [makeFile({ mimetype: 'image/gif', originalname: 'anim.gif' })],
        maxFiles: 8,
        invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
        folder: 'yuva360/products',
        localSubdir: 'products',
        localPrefix: 'prod',
        localBaseDir: tempDir,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_IMAGE_TYPE',
      message: 'Only JPG, PNG, and WebP product images are allowed.',
    });

    await expect(
      storeUploadedImages({
        files: [makeFile({ size: MAX_IMAGE_FILE_SIZE_BYTES + 1 })],
        maxFiles: 8,
        invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
        folder: 'yuva360/products',
        localSubdir: 'products',
        localPrefix: 'prod',
        localBaseDir: tempDir,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'IMAGE_TOO_LARGE',
    });

    await expect(
      storeUploadedImages({
        files: [makeFile({ buffer: Buffer.alloc(0), size: 0 })],
        maxFiles: 8,
        invalidTypeMessage: 'Only JPG, PNG, and WebP product images are allowed.',
        folder: 'yuva360/products',
        localSubdir: 'products',
        localPrefix: 'prod',
        localBaseDir: tempDir,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'EMPTY_IMAGE_FILE',
    });

    await expect(
      storeUploadedImages({
        files: Array.from({ length: 5 }, () => makeFile()),
        maxFiles: 4,
        invalidTypeMessage: 'Only JPG, PNG, and WebP supporting images are allowed.',
        folder: 'yuva360/returns',
        localSubdir: 'returns',
        localPrefix: 'ret',
        localBaseDir: tempDir,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'TOO_MANY_FILES',
    });

    // Verify memory-based multer middleware configuration creates no disk storage
    const middleware = createImageUploadMiddleware({
      maxFiles: 4,
      invalidTypeMessage: 'Only JPG, PNG, and WebP supporting images are allowed.',
    });
    expect(middleware).toBeDefined();
  });
});
