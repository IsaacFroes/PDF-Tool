// The few texts shown outside the page, in the app's language.

'use strict';

const TEXTS = {
  en: {
    leave: 'Close PDF Tool without saving?',
    leaveDetail: 'The changes you made since you last saved will be lost.',
    close: 'Close without saving',
    cancel: 'Cancel',
    folder: 'Choose a folder to save the files in',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select all',
  },
  es: {
    leave: '¿Cerrar PDF Tool sin guardar?',
    leaveDetail: 'Se perderán los cambios que hayas hecho desde la última vez que guardaste.',
    close: 'Cerrar sin guardar',
    cancel: 'Cancelar',
    folder: 'Elige una carpeta donde guardar los archivos',
    cut: 'Cortar',
    copy: 'Copiar',
    paste: 'Pegar',
    selectAll: 'Seleccionar todo',
  },
  'pt-BR': {
    leave: 'Fechar o PDF Tool sem salvar?',
    leaveDetail: 'As alterações feitas desde a última vez que você salvou serão perdidas.',
    close: 'Fechar sem salvar',
    cancel: 'Cancelar',
    folder: 'Escolha uma pasta para salvar os arquivos',
    cut: 'Recortar',
    copy: 'Copiar',
    paste: 'Colar',
    selectAll: 'Selecionar tudo',
  },
};

const texts = (language) => TEXTS[language] ?? TEXTS.en;

module.exports = { texts };
