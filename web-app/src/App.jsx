import React, { useState, useRef, useEffect } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { 
  UploadCloud, 
  FileText, 
  CheckCircle, 
  AlertTriangle, 
  Download, 
  Loader2, 
  Check, 
  X,
  FileCheck,
  RefreshCw,
  Receipt,
  CreditCard,
  Sun,
  Moon
} from 'lucide-react';

// Configurando o worker do PDFJS localmente com o Vite (?url)
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [holeriteFiles, setHoleriteFiles] = useState([]);
  const [comprovanteFiles, setComprovanteFiles] = useState([]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };
  
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [results, setResults] = useState([]);
  const [zipBlob, setZipBlob] = useState(null);
  const [error, setError] = useState('');

  const holeriteInputRef = useRef(null);
  const comprovanteInputRef = useRef(null);

  const isPdfFile = (file) =>
    file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));

  const addFiles = (incomingFiles, type) => {
    const fileArray = Array.from(incomingFiles || []);
    if (fileArray.length === 0) return;

    const validPdfs = fileArray.filter(isPdfFile);
    const hasInvalid = validPdfs.length !== fileArray.length;

    if (validPdfs.length === 0) {
      setError('Por favor, envie apenas arquivos PDF.');
      return;
    }

    const setter = type === 'holerite' ? setHoleriteFiles : setComprovanteFiles;
    setter(prev => {
      const existingKeys = new Set(prev.map(f => `${f.name}-${f.size}-${f.lastModified}`));
      const uniqueNew = validPdfs.filter(
        f => !existingKeys.has(`${f.name}-${f.size}-${f.lastModified}`)
      );
      return [...prev, ...uniqueNew];
    });

    if (hasInvalid) {
      setError('Alguns arquivos ignorados: envie apenas arquivos PDF.');
    } else {
      setError('');
    }
  };

  const removeFile = (e, type, indexToRemove) => {
    e.stopPropagation();
    if (isProcessing) return;
    const setter = type === 'holerite' ? setHoleriteFiles : setComprovanteFiles;
    setter(prev => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleDragOver = (e) => {
    e.preventDefault();
  };

  const handleDrop = (e, type) => {
    e.preventDefault();
    if (isProcessing) return;
    addFiles(e.dataTransfer.files, type);
  };

  const handleFileChange = (e, type) => {
    addFiles(e.target.files, type);
    e.target.value = '';
  };

  const resetAll = () => {
    setHoleriteFiles([]);
    setComprovanteFiles([]);
    setResults([]);
    setProgress(0);
    setZipBlob(null);
    setStatusMessage('');
    setError('');
  };

  // Função para ler texto de uma página ordenando os fragmentos visualmente
  const getPageText = async (pdf, pageNumber) => {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();
    
    const items = textContent.items.map(item => ({
      str: item.str,
      x: item.transform[4],
      y: item.transform[5],
    }));

    // Agrupar itens por linha visual (tolerância de 5 pixels)
    const tolerance = 5;
    const lines = [];
    
    // Ordenar itens do topo para o rodapé (y decrescente)
    const sortedByY = [...items].sort((a, b) => b.y - a.y);
    
    for (const item of sortedByY) {
      let placed = false;
      for (const line of lines) {
        const avgY = line.reduce((sum, it) => sum + it.y, 0) / line.length;
        if (Math.abs(item.y - avgY) < tolerance) {
          line.push(item);
          placed = true;
          break;
        }
      }
      if (!placed) {
        lines.push([item]);
      }
    }
    
    // Ordenar cada linha da esquerda para a direita (x crescente) e juntar
    const sortedLines = lines.map(line => {
      return line.sort((a, b) => a.x - b.x).map(it => it.str).join(' ');
    });
    
    return sortedLines.join('\n');
  };

  const processPDFs = async () => {
    if (holeriteFiles.length === 0 || comprovanteFiles.length === 0) {
      setError('Selecione ao menos um PDF de holerites e um PDF de comprovantes para continuar.');
      return;
    }

    setIsProcessing(true);
    setProgress(5);
    setStatusMessage('Lendo os arquivos PDF...');
    setResults([]);
    setZipBlob(null);
    setError('');

    try {
      // 1. Carregar todos os PDFs na memória
      const holeriteBuffers = await Promise.all(holeriteFiles.map(f => f.arrayBuffer()));
      const comprovanteBuffers = await Promise.all(comprovanteFiles.map(f => f.arrayBuffer()));

      // Passa uma cópia (slice) de cada buffer para o PDFJS para evitar que ele seja desconectado (detached) pelo Worker
      const holeritePdfDocs = await Promise.all(
        holeriteBuffers.map(buf => pdfjsLib.getDocument({ data: buf.slice(0) }).promise)
      );
      const comprovantePdfDocs = await Promise.all(
        comprovanteBuffers.map(buf => pdfjsLib.getDocument({ data: buf.slice(0) }).promise)
      );

      setProgress(15);
      setStatusMessage('Buscando funcionários nos holerites...');

      // 2. Extrair nomes e páginas de todos os arquivos de holerites
      const nomesPaginasHolerites = {};
      const totalPagesHolerites = holeritePdfDocs.reduce((sum, doc) => sum + doc.numPages, 0);
      let processedHoleritePages = 0;

      for (let fileIndex = 0; fileIndex < holeritePdfDocs.length; fileIndex++) {
        const pdfDoc = holeritePdfDocs[fileIndex];
        for (let i = 1; i <= pdfDoc.numPages; i++) {
          const text = await getPageText(pdfDoc, i);
          // Regex idêntica ao Python, mas suportando caracteres com acento (À-ÿ)
          const regex = /Empregado\.\:\s*\d+\s*-\s*([\w\s\.\-À-ÿ]+?)\s+Admissão/g;
          let match;
          const seenOnPage = new Set();
          while ((match = regex.exec(text)) !== null) {
            const nome = match[1].trim();
            if (seenOnPage.has(nome)) continue;
            seenOnPage.add(nome);

            if (!nomesPaginasHolerites[nome]) {
              nomesPaginasHolerites[nome] = [{ fileIndex, pageIndex: i - 1 }];
            } else {
              nomesPaginasHolerites[nome].push({ fileIndex, pageIndex: i - 1 });
            }
          }
          processedHoleritePages++;
          setProgress(15 + Math.round((processedHoleritePages / totalPagesHolerites) * 20));
        }
      }

      const nomesEncontrados = Object.keys(nomesPaginasHolerites);
      if (nomesEncontrados.length === 0) {
        throw new Error('Nenhum nome de funcionário foi encontrado nos holerites. Verifique se o formato está correto.');
      }

      setProgress(40);
      setStatusMessage('Analisando comprovantes...');

      // 3. Extrair texto de todas as páginas de todos os arquivos de comprovantes
      const totalPagesComprovantes = comprovantePdfDocs.reduce((sum, doc) => sum + doc.numPages, 0);
      const comprovantesTextos = [];
      let processedComprovantePages = 0;

      for (let fileIndex = 0; fileIndex < comprovantePdfDocs.length; fileIndex++) {
        const pdfDoc = comprovantePdfDocs[fileIndex];
        for (let i = 1; i <= pdfDoc.numPages; i++) {
          const text = await getPageText(pdfDoc, i);
          comprovantesTextos.push({ fileIndex, pageIndex: i - 1, text });
          processedComprovantePages++;
          setProgress(40 + Math.round((processedComprovantePages / totalPagesComprovantes) * 20));
        }
      }

      setProgress(60);
      setStatusMessage('Fazendo o matching e montando novos PDFs...');

      // 4. Carregar todos os PDFs com pdf-lib para fatiar/mesclar
      const libHoleritesList = await Promise.all(
        holeriteBuffers.map(buf => PDFDocument.load(buf))
      );
      const libComprovantesList = await Promise.all(
        comprovanteBuffers.map(buf => PDFDocument.load(buf))
      );
      
      const zip = new JSZip();
      const processResults = [];

      // Loop por cada funcionário para fatiar e empacotar
      const totalNomes = nomesEncontrados.length;
      for (let index = 0; index < totalNomes; index++) {
        const nome = nomesEncontrados[index];
        const paginasHolerite = nomesPaginasHolerites[nome];

        // Criar novo PDF
        const finalPdf = await PDFDocument.create();

        // Adicionar todas as páginas de holerites do funcionário (de todos os arquivos)
        for (const { fileIndex, pageIndex } of paginasHolerite) {
          const [holeritePageCopied] = await finalPdf.copyPages(libHoleritesList[fileIndex], [pageIndex]);
          finalPdf.addPage(holeritePageCopied);
        }

        // Buscar TODAS as correspondências em todos os arquivos de comprovantes
        const paginasComprovante = [];
        for (const comp of comprovantesTextos) {
          if (comp.text.includes(nome)) {
            paginasComprovante.push({ fileIndex: comp.fileIndex, pageIndex: comp.pageIndex });
          }
        }

        for (const { fileIndex, pageIndex } of paginasComprovante) {
          const [comprovantePageCopied] = await finalPdf.copyPages(libComprovantesList[fileIndex], [pageIndex]);
          finalPdf.addPage(comprovantePageCopied);
        }

        const comprovanteEncontrado = paginasComprovante.length > 0;

        // Salvar PDF final do funcionário
        const pdfBytes = await finalPdf.save();
        
        // Nome de arquivo limpo/seguro
        const nomeArquivoSeguro = nome.replace(/[^a-zA-Z0-9\s_]/g, '').trim();
        const nomeFinalArquivo = comprovanteEncontrado 
          ? `${nomeArquivoSeguro}.pdf` 
          : `_Sem_comprovante_${nomeArquivoSeguro}.pdf`;

        // Adicionar ao ZIP
        zip.file(nomeFinalArquivo, pdfBytes);

        processResults.push({
          nome,
          encontrado: comprovanteEncontrado,
          qtdHolerites: paginasHolerite.length,
          qtdComprovantes: paginasComprovante.length,
          arquivo: nomeFinalArquivo
        });

        setProgress(60 + Math.round((index / totalNomes) * 30));
      }

      setStatusMessage('Empacotando resultados no arquivo ZIP...');
      const zipContent = await zip.generateAsync({ type: 'blob' });
      setZipBlob(zipContent);
      setResults(processResults);
      setProgress(100);
      setStatusMessage('Concluído com sucesso!');
    } catch (err) {
      console.error(err);
      setError(err.message || 'Erro durante o processamento. Certifique-se de que os PDFs são válidos.');
    } finally {
      setIsProcessing(false);
    }
  };

  const downloadZip = () => {
    if (!zipBlob) return;
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'PDFs_Extraidos.zip';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="container">
      <header>
        <div className="logo-container">
          <img src="logo_chico.png" alt="Chico Eletro Logo" className="logo-img" />
        </div>
        <div className="header-text">
          <h1>Divisor de Holerites & Comprovantes</h1>
          <p className="subtitle">
            Processe e separe os holerites com seus comprovantes de forma rápida, local e 100% segura.
          </p>
        </div>
        <div className="theme-toggle-container">
          <button className="theme-toggle" onClick={toggleTheme} title="Alternar tema">
            {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
          </button>
        </div>
      </header>

      {error && (
        <div className="alert alert-danger" id="error-alert">
          <AlertTriangle size={20} />
          <span>{error}</span>
        </div>
      )}

      {/* Upload Zone */}
      <div className="card">
        <div className="drop-grid">
          {/* Holerites */}
          <div 
            className={`drop-zone ${holeriteFiles.length > 0 ? 'completed' : ''}`}
            onDragOver={handleDragOver}
            onDrop={(e) => handleDrop(e, 'holerite')}
            onClick={() => !isProcessing && holeriteInputRef.current?.click()}
          >
            <input 
              type="file" 
              accept=".pdf" 
              multiple
              style={{ display: 'none' }}
              ref={holeriteInputRef}
              onChange={(e) => handleFileChange(e, 'holerite')}
              disabled={isProcessing}
            />
            <Receipt className="drop-icon" size={48} />
            <h3>1. Arquivos de Holerites {holeriteFiles.length > 0 && `(${holeriteFiles.length})`}</h3>
            <p>Arraste um ou mais PDFs de holerites aqui ou clique para selecionar</p>
            {holeriteFiles.length > 0 && (
              <>
                <div className="file-list">
                  {holeriteFiles.map((file, idx) => (
                    <div className="file-info" key={`${file.name}-${file.size}-${idx}`} onClick={(e) => e.stopPropagation()}>
                      <div className="file-info-label">
                        <FileText size={16} style={{ flexShrink: 0 }} />
                        <span className="file-info-name" title={file.name}>{file.name}</span>
                        <span className="file-info-size">({(file.size / 1024).toFixed(1)} KB)</span>
                      </div>
                      <button
                        type="button"
                        className="file-remove-btn"
                        onClick={(e) => removeFile(e, 'holerite', idx)}
                        disabled={isProcessing}
                        title="Remover arquivo"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="file-add-hint">+ Clique ou arraste para adicionar mais PDFs</div>
              </>
            )}
          </div>

          {/* Comprovantes */}
          <div 
            className={`drop-zone ${comprovanteFiles.length > 0 ? 'completed' : ''}`}
            onDragOver={handleDragOver}
            onDrop={(e) => handleDrop(e, 'comprovante')}
            onClick={() => !isProcessing && comprovanteInputRef.current?.click()}
          >
            <input 
              type="file" 
              accept=".pdf" 
              multiple
              style={{ display: 'none' }}
              ref={comprovanteInputRef}
              onChange={(e) => handleFileChange(e, 'comprovante')}
              disabled={isProcessing}
            />
            <CreditCard className="drop-icon" size={48} />
            <h3>2. Arquivos de Comprovantes {comprovanteFiles.length > 0 && `(${comprovanteFiles.length})`}</h3>
            <p>Arraste um ou mais PDFs de comprovantes aqui ou clique para selecionar</p>
            {comprovanteFiles.length > 0 && (
              <>
                <div className="file-list">
                  {comprovanteFiles.map((file, idx) => (
                    <div className="file-info" key={`${file.name}-${file.size}-${idx}`} onClick={(e) => e.stopPropagation()}>
                      <div className="file-info-label">
                        <FileText size={16} style={{ flexShrink: 0 }} />
                        <span className="file-info-name" title={file.name}>{file.name}</span>
                        <span className="file-info-size">({(file.size / 1024).toFixed(1)} KB)</span>
                      </div>
                      <button
                        type="button"
                        className="file-remove-btn"
                        onClick={(e) => removeFile(e, 'comprovante', idx)}
                        disabled={isProcessing}
                        title="Remover arquivo"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="file-add-hint">+ Clique ou arraste para adicionar mais PDFs</div>
              </>
            )}
          </div>
        </div>

        <div className="actions">
          {(!results.length && !isProcessing) ? (
            <button 
              className="btn btn-primary" 
              onClick={processPDFs}
              disabled={holeriteFiles.length === 0 || comprovanteFiles.length === 0}
              id="btn-processar"
            >
              Processar PDFs
            </button>
          ) : (
            <button 
              className="btn btn-primary" 
              style={{ background: 'var(--bg-tertiary)' }}
              onClick={resetAll}
              disabled={isProcessing}
              id="btn-resetar"
            >
              <RefreshCw size={18} />
              Limpar Tudo
            </button>
          )}

          {zipBlob && (
            <button 
              className="btn btn-success" 
              onClick={downloadZip}
              id="btn-download"
            >
              <Download size={18} />
              Baixar Todos (.ZIP)
            </button>
          )}
        </div>

        {/* Progress Bar */}
        {(isProcessing || progress > 0) && (
          <div style={{ marginTop: '2rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              <span>{statusMessage}</span>
              <span>{progress}%</span>
            </div>
            <div className="progress-container">
              <div className="progress-bar" style={{ width: `${progress}%` }}></div>
            </div>
          </div>
        )}
      </div>

      {/* Results View */}
      {results.length > 0 && (
        <div className="card">
          <div className="status-header">
            <h2>Funcionários Processados ({results.length})</h2>
            <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              Total com comprovante: {results.filter(r => r.encontrado).length}
            </div>
          </div>

          <div className="status-grid">
            {results.map((result, i) => (
              <div className="status-row" key={i}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                  {result.encontrado ? (
                    <FileCheck size={18} style={{ color: 'var(--color-success)' }} />
                  ) : (
                    <AlertTriangle size={18} style={{ color: 'var(--color-warning)' }} />
                  )}
                  <span className="employee-name">{result.nome}</span>
                </div>
                <div className="badge-group">
                  {result.qtdHolerites > 1 && (
                    <span className="badge badge-info">
                      {result.qtdHolerites} Holerites
                    </span>
                  )}
                  <span className={`badge ${result.encontrado ? 'badge-success' : 'badge-warning'}`}>
                    {result.qtdComprovantes === 0
                      ? 'Sem Comprovante'
                      : result.qtdComprovantes === 1
                        ? 'Comprovante OK'
                        : `${result.qtdComprovantes} Comprovantes OK`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <footer>
        <p>Processado localmente — Nenhum arquivo é transferido para servidores externos.</p>
      </footer>
    </div>
  );
}
