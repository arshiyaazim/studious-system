import { Request, Response } from 'express';
import * as gatewayService from './gateway.service';

/**
 * Test connection endpoint (GET)
 * Validates gateway secret from headers and backend connectivity
 * GET /api/v1/gateway/test
 * Headers: x-gateway-secret
 */
export const testConnectionGet = async (req: Request, res: Response) => {
  try {
    const secret = req.headers['x-gateway-secret'] as string;

    if (!secret) {
      return res.status(400).json({
        success: false,
        message: 'Gateway secret is required in x-gateway-secret header',
        code: 'MISSING_SECRET'
      });
    }

    const result = await gatewayService.validateGatewaySecret(secret);

    if (result.valid) {
      return res.status(200).json({
        success: true,
        message: 'Gateway connection successful',
        code: 'GATEWAY_CONNECTED',
        method: 'GET',
        timestamp: new Date().toISOString(),
        backendVersion: '1.0.2'
      });
    } else {
      return res.status(401).json({
        success: false,
        message: 'Invalid gateway secret',
        code: 'INVALID_SECRET'
      });
    }
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Internal server error',
      code: 'GATEWAY_ERROR'
    });
  }
};

/**
 * Test connection endpoint (POST)
 * Validates gateway secret and backend connectivity
 * POST /api/v1/gateway/test
 * Body: { secret: string }
 */
export const testConnection = async (req: Request, res: Response) => {
  try {
    const { secret } = req.body;

    if (!secret) {
      return res.status(400).json({
        success: false,
        message: 'Gateway secret is required',
        code: 'MISSING_SECRET'
      });
    }

    const result = await gatewayService.validateGatewaySecret(secret);

    if (result.valid) {
      return res.status(200).json({
        success: true,
        message: 'Gateway connection successful',
        code: 'GATEWAY_CONNECTED',
        timestamp: new Date(),
        backendVersion: '1.0.2'
      });
    } else {
      return res.status(401).json({
        success: false,
        message: 'Invalid gateway secret',
        code: 'INVALID_SECRET'
      });
    }
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Internal server error',
      code: 'GATEWAY_ERROR'
    });
  }
};

/**
 * Status endpoint for backend health check
 * Validates gateway secret and returns comprehensive status
 * GET /api/v1/gateway/status
 * Headers: x-gateway-secret
 */
export const getStatus = async (req: Request, res: Response) => {
  try {
    const secret = req.headers['x-gateway-secret'] as string;

    if (!secret) {
      return res.status(400).json({
        success: false,
        message: 'Gateway secret is required in x-gateway-secret header',
        code: 'MISSING_SECRET'
      });
    }

    const result = await gatewayService.validateGatewaySecret(secret);

    if (!result.valid) {
      return res.status(401).json({
        success: false,
        message: 'Invalid gateway secret',
        code: 'INVALID_SECRET'
      });
    }

    // Return status with environment checks
    return res.status(200).json({
      success: true,
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV,
      checks: {
        jwt_access_secret: !!process.env.JWT_ACCESS_SECRET,
        jwt_refresh_secret: !!process.env.JWT_REFRESH_SECRET,
        sms_gateway_secret: !!process.env.SMS_GATEWAY_SECRET,
        admin_onboarding_phone: !!process.env.ADMIN_ONBOARDING_PHONE,
        apk_download_url: !!process.env.APK_DOWNLOAD_URL,
        database_url: !!process.env.DATABASE_URL,
        redis_url: !!process.env.REDIS_URL
      }
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Internal server error',
      code: 'GATEWAY_ERROR'
    });
  }
};

/**
 * SMS processing endpoint
 * Receives SMS from gateway app, processes employee lookup, sends reply
 * POST /api/v1/gateway/sms
 * Body: { secret: string, from: string, message: string }
 */
export const processSMS = async (req: Request, res: Response) => {
  try {
    const { secret, from, message } = req.body;

    if (!secret || !from || !message) {
      return res.status(400).json({
        success: false,
        message: 'secret, from, and message are required',
        code: 'MISSING_FIELDS'
      });
    }

    const result = await gatewayService.processSMS(secret, from, message);

    const statusCode = result.success ? 200 : 400;
    return res.status(statusCode).json(result);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Internal server error',
      code: 'GATEWAY_ERROR'
    });
  }
};
