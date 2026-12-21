// Multer-compatible upload handling for the on-device runtime: the uploaded FormData file is written
// into the device file system at the path the coach server's diskStorage configuration chooses.
import * as vfs from './node/vfs.js';
import { isFormDataLike } from './express.js';

class MulterError extends Error {
  constructor(code, field) {
    super(code === 'LIMIT_FILE_SIZE' ? 'File too large' : 'Unexpected upload');
    this.name = 'MulterError';
    this.code = code;
    this.field = field;
  }
}

function call(callbackStyle, ...args) {
  return new Promise((resolve, reject) => {
    callbackStyle(...args, (error, value) => (error ? reject(error) : resolve(value)));
  });
}

function multer({ storage, limits = {}, fileFilter } = {}) {
  return {
    single(field) {
      return async (request, _response, next) => {
        try {
          const form = request.rawBody;
          if (!isFormDataLike(form)) throw new MulterError('LIMIT_UNEXPECTED_FILE', field);
          const body = {};
          let file = null;
          let fileCount = 0;
          for (const [key, value] of form.entries()) {
            if (typeof value === 'string') body[key] = value;
            else if (key === field) {
              fileCount += 1;
              file = value;
            } else {
              throw new MulterError('LIMIT_UNEXPECTED_FILE', key);
            }
          }
          request.body = body;
          if (limits.files !== undefined && fileCount > limits.files) throw new MulterError('LIMIT_FILE_COUNT', field);
          if (!file) {
            next();
            return;
          }
          const info = {
            fieldname: field,
            originalname: file.name || 'upload',
            encoding: '7bit',
            mimetype: file.type || 'application/octet-stream',
          };
          if (fileFilter) {
            const accepted = await call(fileFilter, request, info);
            if (accepted === false) {
              next();
              return;
            }
          }
          if (limits.fileSize !== undefined && file.size > limits.fileSize) throw new MulterError('LIMIT_FILE_SIZE', field);
          const destination = storage?.destination ? await call(storage.destination, request, info) : '/data/uploads';
          const filename = storage?.filename ? await call(storage.filename, request, info) : `${crypto.randomUUID()}`;
          const filePath = `${destination}/${filename}`;
          await vfs.writeFile(filePath, file);
          request.file = { ...info, destination, filename, path: filePath, size: file.size };
          next();
        } catch (error) {
          next(error);
        }
      };
    },
  };
}

multer.diskStorage = (options) => options;
multer.memoryStorage = () => ({});
multer.MulterError = MulterError;

export { MulterError };
export default multer;
