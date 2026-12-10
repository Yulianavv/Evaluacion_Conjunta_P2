import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { IS_PUBLIC_KEY } from './auth/decorators/public/public.decorator.js';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('health', () => {
    it('responde ok con el nombre del servicio y una marca de tiempo ISO', () => {
      const result = appController.health();
      expect(result.status).toBe('ok');
      expect(result.service).toBe('user-service');
      expect(new Date(result.timestamp).toISOString()).toBe(result.timestamp);
    });

    it('es pública (no requiere JWT) y no expone datos internos', () => {
      const handler = Object.getOwnPropertyDescriptor(AppController.prototype, 'health')?.value as object;
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
      expect(Object.keys(appController.health()).sort()).toEqual(['service', 'status', 'timestamp']);
    });
  });
});
