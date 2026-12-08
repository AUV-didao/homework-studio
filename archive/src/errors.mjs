import { ERROR_HTTP_STATUS } from './contracts.mjs';

// 统一业务异常：HTTP 层只按 code 映射状态码与中文提示，不猜原因。
export class AppError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
    this.status = ERROR_HTTP_STATUS[code] ?? 500;
  }

  toJSON() {
    const body = { error: { code: this.code, message: this.message } };
    if (this.details !== undefined) body.error.details = this.details;
    return body;
  }
}

export const notFound = (what) => new AppError('E_NOT_FOUND', `${what}不存在`);

export const conflict = (message, details) => new AppError('E_VERSION_CONFLICT', message, details);

export const invalidConfig = (errors) =>
  new AppError('E_CONFIG_INVALID', '教学配置不完整或不合法，已拒绝提交', { fields: errors });

export const invalidPayload = (errors) =>
  new AppError('E_PAYLOAD_INVALID', '请求内容不合法', { fields: errors });
