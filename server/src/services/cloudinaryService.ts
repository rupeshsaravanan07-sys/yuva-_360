import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import { env, isCloudinaryConfigured } from '../config/env';

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const ALLOWED_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;
export const MAX_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024;

export interface UploadableImageFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size?: number;
}

export interface CloudinaryUploadParams {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  folder: string;
}

export interface CloudinaryUploadedAsset {
  secureUrl: string;
  publicId?: string;
}

export type CloudinaryUploadImplementation = (
  params: CloudinaryUploadParams,
) => Promise<CloudinaryUploadedAsset | string>;

export type CloudinaryDestroyImplementation = (publicId: string) => Promise<void>;

export class ImageUploadError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'ImageUploadError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

let customCloudinaryUploadImpl: CloudinaryUploadImplementation | undefined;
let customCloudinaryDestroyImpl: CloudinaryDestroyImplementation | undefined;

export function setCloudinaryUploadImplementation(
  fn?: CloudinaryUploadImplementation,
): void {
  customCloudinaryUploadImpl = fn;
}

export function setCloudinaryDestroyImplementation(
  fn?: CloudinaryDestroyImplementation,
): void {
  customCloudinaryDestroyImpl = fn;
}

export function resetCloudinaryRuntimeState(): void {
  customCloudinaryUploadImpl = undefined;
  customCloudinaryDestroyImpl = undefined;
}

/**
 * Redacts Cloudinary secrets, API keys, and query/header tokens from errors
 * before returning messages or logging failures.
 */
export function redactCloudinaryErrorText(message: string): string {
  let cleaned = message;
  if (env.cloudinaryApiSecret) {
    cleaned = cleaned.split(env.cloudinaryApiSecret).join('[REDACTED_SECRET]');
  }
  if (env.cloudinaryApiKey) {
    cleaned = cleaned.split(env.cloudinaryApiKey).join('[REDACTED_KEY]');
  }
  return cleaned
    .replace(/(api_secret|api_key|secret|signature)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .slice(0, 500);
}

function sanitizeImageExtension(originalname: string): string {
  const ext = path.extname(originalname || '').toLowerCase();
  return (ALLOWED_IMAGE_EXTENSIONS as readonly string[]).includes(ext) ? ext : '.jpg';
}

export function validateImageFileMetadata(
  file: Pick<UploadableImageFile, 'mimetype' | 'size' | 'buffer'>,
  invalidTypeMessage = 'Only JPG, PNG, and WebP images are allowed.',
): void {
  if (!(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(file.mimetype)) {
    throw new ImageUploadError(invalidTypeMessage, 400, 'INVALID_IMAGE_TYPE');
  }
  const size = typeof file.size === 'number' ? file.size : file.buffer.length;
  if (size <= 0) {
    throw new ImageUploadError('Uploaded image file is empty.', 400, 'EMPTY_IMAGE_FILE');
  }
  if (size > MAX_IMAGE_FILE_SIZE_BYTES) {
    throw new ImageUploadError(
      'Image file size must not exceed 5 MB.',
      400,
      'IMAGE_TOO_LARGE',
    );
  }
}

function configureCloudinaryClient(): void {
  cloudinary.config({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    api_secret: env.cloudinaryApiSecret,
    secure: true,
  });
}

async function uploadBufferToCloudinary(
  params: CloudinaryUploadParams,
): Promise<CloudinaryUploadedAsset> {
  if (customCloudinaryUploadImpl) {
    const res = await customCloudinaryUploadImpl(params);
    return typeof res === 'string' ? { secureUrl: res } : res;
  }

  configureCloudinaryClient();

  return new Promise<CloudinaryUploadedAsset>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: params.folder,
        resource_type: 'image',
        use_filename: false,
        unique_filename: true,
      },
      (error, result) => {
        if (error || !result?.secure_url) {
          const rawMsg =
            error?.message || 'Cloudinary upload did not return a secure_url.';
          reject(
            new ImageUploadError(
              `Cloudinary upload failed: ${redactCloudinaryErrorText(rawMsg)}`,
              502,
              'CLOUDINARY_UPLOAD_FAILED',
            ),
          );
          return;
        }
        resolve({
          secureUrl: result.secure_url,
          ...(result.public_id ? { publicId: result.public_id } : {}),
        });
      },
    );

    stream.on('error', (streamErr) => {
      const rawMsg =
        streamErr instanceof Error ? streamErr.message : String(streamErr);
      reject(
        new ImageUploadError(
          `Cloudinary upload failed: ${redactCloudinaryErrorText(rawMsg)}`,
          502,
          'CLOUDINARY_UPLOAD_FAILED',
        ),
      );
    });

    stream.end(params.buffer);
  });
}

async function destroyCloudinaryAsset(publicId: string): Promise<void> {
  if (customCloudinaryDestroyImpl) {
    await customCloudinaryDestroyImpl(publicId);
    return;
  }

  configureCloudinaryClient();
  await cloudinary.uploader.destroy(publicId, {
    resource_type: 'image',
    invalidate: false,
  });
}

async function cleanupUploadedCloudinaryAssets(
  assets: CloudinaryUploadedAsset[],
): Promise<void> {
  const publicIds = assets
    .map((asset) => asset.publicId?.trim())
    .filter((id): id is string => Boolean(id));

  if (publicIds.length === 0) return;

  await Promise.allSettled(
    publicIds.map(async (publicId) => {
      try {
        await destroyCloudinaryAsset(publicId);
      } catch (cleanupErr) {
        const rawMsg =
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        console.warn(
          `[ImageUpload] Best-effort Cloudinary cleanup failed for asset "${publicId}": ${redactCloudinaryErrorText(rawMsg)}`,
        );
      }
    }),
  );
}

function saveImageToLocalDevDisk(params: {
  file: UploadableImageFile;
  localSubdir: 'products' | 'returns';
  localPrefix: string;
  localBaseDir?: string;
}): string {
  const baseDir =
    params.localBaseDir ?? path.resolve(process.cwd(), 'public', 'uploads');
  const targetDir = path.resolve(baseDir, params.localSubdir);
  fs.mkdirSync(targetDir, { recursive: true });

  const safeExt = sanitizeImageExtension(params.file.originalname);
  const filename = `${params.localPrefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${safeExt}`;
  fs.writeFileSync(path.join(targetDir, filename), params.file.buffer);
  return `/uploads/${params.localSubdir}/${filename}`;
}

export async function storeUploadedImages(params: {
  files: UploadableImageFile[];
  maxFiles: number;
  invalidTypeMessage: string;
  folder: string;
  localSubdir: 'products' | 'returns';
  localPrefix: string;
  localBaseDir?: string;
}): Promise<string[]> {
  if (params.files.length > params.maxFiles) {
    throw new ImageUploadError(
      `Maximum ${params.maxFiles} image(s) allowed per upload.`,
      400,
      'TOO_MANY_FILES',
    );
  }

  for (const file of params.files) {
    validateImageFileMetadata(file, params.invalidTypeMessage);
  }

  if (params.files.length === 0) {
    return [];
  }

  if (isCloudinaryConfigured()) {
    const settled = await Promise.allSettled(
      params.files.map((file) =>
        uploadBufferToCloudinary({
          buffer: file.buffer,
          mimetype: file.mimetype,
          originalname: file.originalname,
          folder: params.folder,
        }),
      ),
    );

    const succeeded: CloudinaryUploadedAsset[] = [];
    let firstFailure: unknown = null;
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        succeeded.push(outcome.value);
      } else if (firstFailure === null) {
        firstFailure = outcome.reason;
      }
    }

    if (firstFailure !== null) {
      await cleanupUploadedCloudinaryAssets(succeeded);
      if (firstFailure instanceof ImageUploadError) {
        throw firstFailure;
      }
      const rawMsg =
        firstFailure instanceof Error ? firstFailure.message : String(firstFailure);
      throw new ImageUploadError(
        `Cloudinary upload failed: ${redactCloudinaryErrorText(rawMsg)}`,
        502,
        'CLOUDINARY_UPLOAD_FAILED',
      );
    }

    return succeeded.map((asset) => asset.secureUrl);
  }

  if (env.isProd) {
    throw new ImageUploadError(
      'Image storage is unavailable because Cloudinary is not configured for production.',
      503,
      'CLOUDINARY_NOT_CONFIGURED',
    );
  }

  return params.files.map((file) =>
    saveImageToLocalDevDisk({
      file,
      localSubdir: params.localSubdir,
      localPrefix: params.localPrefix,
      localBaseDir: params.localBaseDir,
    }),
  );
}

export function createImageUploadMiddleware(options: {
  maxFiles: number;
  invalidTypeMessage: string;
}) {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_IMAGE_FILE_SIZE_BYTES,
      files: options.maxFiles,
    },
    fileFilter: (_req, file, cb) => {
      if ((ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error(options.invalidTypeMessage));
      }
    },
  });
}

export function createImageUploadHandler(options: {
  maxFiles: number;
  invalidTypeMessage: string;
  folder: string;
  localSubdir: 'products' | 'returns';
  localPrefix: string;
}): RequestHandler {
  const upload = createImageUploadMiddleware({
    maxFiles: options.maxFiles,
    invalidTypeMessage: options.invalidTypeMessage,
  });

  return (req: Request, res: Response) => {
    upload.array('images', options.maxFiles)(req, res, async (err) => {
      if (err) {
        const message =
          err instanceof Error && err.message ? err.message : 'Image upload failed.';
        res.status(400).json({ error: message });
        return;
      }

      try {
        const files = (req.files as Express.Multer.File[]) ?? [];
        const urls = await storeUploadedImages({
          files,
          maxFiles: options.maxFiles,
          invalidTypeMessage: options.invalidTypeMessage,
          folder: options.folder,
          localSubdir: options.localSubdir,
          localPrefix: options.localPrefix,
        });
        res.status(201).json({ urls });
      } catch (uploadErr) {
        if (uploadErr instanceof ImageUploadError) {
          console.error(
            `[ImageUpload:${options.localSubdir}] ${uploadErr.code}: ${redactCloudinaryErrorText(uploadErr.message)}`,
          );
          res.status(uploadErr.statusCode).json({
            error: uploadErr.message,
            code: uploadErr.code,
          });
          return;
        }
        const rawMsg =
          uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
        console.error(
          `[ImageUpload:${options.localSubdir}] unexpected failure: ${redactCloudinaryErrorText(rawMsg)}`,
        );
        res.status(500).json({ error: 'Image upload failed.' });
      }
    });
  };
}
