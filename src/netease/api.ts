import apiModule from '@neteasecloudmusicapienhanced/api';

export interface NcmResponse<T = Record<string, unknown>> {
  status: number;
  body: T;
  cookie?: string[];
}

type NcmMethod = (params?: Record<string, unknown>) => Promise<NcmResponse>;

export interface NcmApi {
  cloudsearch: NcmMethod;
  login_qr_key: NcmMethod;
  login_qr_create: NcmMethod;
  login_qr_check: NcmMethod;
  login_status: NcmMethod;
  user_playlist: NcmMethod;
  playlist_create: NcmMethod;
  playlist_tracks: NcmMethod;
  playlist_track_all: NcmMethod;
  like: NcmMethod;
  likelist: NcmMethod;
}

const rawApi = (
  (apiModule as unknown as { default?: Record<string, unknown> }).default ?? apiModule
) as unknown as NcmApi;

export const ncmApi: NcmApi = rawApi;
