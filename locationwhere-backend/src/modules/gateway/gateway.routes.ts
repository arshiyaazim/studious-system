import { Router } from 'express';
import * as gatewayController from './gateway.controller';

const router = Router();

/**
 * Test endpoint for SMS Gateway Android app (GET)
 * Validates the gateway secret and confirms backend connectivity
 * GET /api/v1/gateway/test
 * Headers: x-gateway-secret
 */
router.get('/test', gatewayController.testConnectionGet);

/**
 * Test endpoint for SMS Gateway Android app (POST)
 * Validates the gateway secret and confirms backend connectivity
 * POST /api/v1/gateway/test
 * Body: { secret: string }
 */
router.post('/test', gatewayController.testConnection);

/**
 * Status endpoint for SMS Gateway backend health check
 * Validates the gateway secret and returns backend status
 * GET /api/v1/gateway/status
 * Headers: x-gateway-secret
 */
router.get('/status', gatewayController.getStatus);

/**
 * SMS processing endpoint
 * Receives SMS from gateway app and processes employee lookup
 * POST /api/v1/gateway/sms
 * Body: { secret: string, from: string, message: string }
 */
router.post('/sms', gatewayController.processSMS);

export default router;
