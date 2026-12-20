import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// Dates and numbers follow the chosen language (spec v0.8 section 7.1).
registerLocaleData(localeFr);

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
