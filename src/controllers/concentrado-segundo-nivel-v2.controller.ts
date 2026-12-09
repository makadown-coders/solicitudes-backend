import { Request, Response } from 'express';
import ConcentradoSegundoNivelV2Service from '../services/concentrado-segundo-nivel-v2.service';
import { exportarMatrizHospitalariaJurisdiccional } from '../services/matriz-hospitalaria-excel';

export default class ConcentradoSegundoNivelV2Controller {
  private readonly service = new ConcentradoSegundoNivelV2Service();

  consultar = async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await this.service.consultar({
        desde: req.query.desde,
        hasta: req.query.hasta,
        jurisdiccion: req.query.jurisdiccion,
        municipio: req.query.municipio,
        clues: req.query.clues,
        search: req.query.search,
        clave: req.query.clave,
        tipoInsumo: req.query.tipoInsumo,
        page: req.query.page,
        pageSize: req.query.pageSize,
      }));
    } catch (error: any) {
      const status = error instanceof RangeError ? 400 : 500;
      res.status(status).json({
        ok: false,
        error: 'concentrado_segundo_nivel_v2_failed',
        detail: error?.message,
      });
    }
  };

  exportar = async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await this.service.consultar({
        desde: req.query.desde,
        hasta: req.query.hasta,
        jurisdiccion: req.query.jurisdiccion,
        municipio: req.query.municipio,
        clues: req.query.clues,
        search: req.query.search,
        clave: req.query.clave,
        tipoInsumo: req.query.tipoInsumo,
        page: 1,
        pageSize: 50000,
        export: true,
      }));
    } catch (error: any) {
      const status = error instanceof RangeError ? 400 : 500;
      res.status(status).json({
        ok: false,
        error: 'exportar_concentrado_segundo_nivel_v2_failed',
        detail: error?.message,
      });
    }
  };

  matrizDistribucion = async (req: Request, res: Response): Promise<void> => {
    try {
      const intervalo = { desde: req.query.desde, hasta: req.query.hasta };
      if (req.query.formato === 'xlsx') {
        const archivo = await exportarMatrizHospitalariaJurisdiccional(intervalo);
        res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
          .attachment('matriz_distribucion_hospitalaria.xlsx')
          .send(Buffer.from(archivo));
        return;
      }
      res.json(await this.service.matrizDistribucion(intervalo));
    } catch (error: any) {
      res.status(400).json({
        ok: false,
        error: 'matriz_distribucion_segundo_nivel_v2_failed',
        detail: error?.message,
      });
    }
  };
}
