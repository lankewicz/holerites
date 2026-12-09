import { useState, useRef, useEffect } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  FileText,
  AlertTriangle,
  Download,
  X,
  FileCheck,
  RefreshCw,
  Receipt,
  CreditCard,
  FilePlus2,
  Sun,
  Moon,
  Plus,
  Trash2
} from 'lucide-react';

// Configurando o worker do PDFJS localmente com o Vite (?url)
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const createInitialSlots = () => [
  { id: 1, title: 'Arquivo de Holerites', type: 'holerite', file: null },
  { id: 2, title: 'Arquivo de Comprovantes', type: 'comprovante', file: null },
];

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [slots, setSlots] = useState(createInitialSlots);
  const nextSlotIdRef = useRef(3);
  const inputRefs = useRef({});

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

  const isPdfFile = (file) =>
    file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));

  const clearPreviousResults = () => {
    if (results.length > 0 || zipBlob) {
      setResults([]);
      setZipBlob(null);
      setProgress(0);
      setStatusMessage('');
    }
  };

  const setSlotFile = (slotId, file) => {
    if (!isPdfFile(file)) {
      setError('Por favor, envie apenas arquivos PDF.');
      return;
    }
    setSlots(prev =>
      prev.map(slot => (slot.id === slotId ? { ...slot, file } : slot))
    );
    clearPreviousResults();
    setError('');
  };

  const clearSlotFile = (e, slotId) => {
    e.stopPropagation();
    if (isProcessing) return;
    setSlots(prev =>
      prev.map(slot => (slot.id === slotId ? { ...slot, file: null } : slot))
    );
    clearPreviousResults();
  };

  const addSlot = () => {
    if (isProcessing) return;
    const newId = nextSlotIdRef.current++;
    setSlots(prev => [
      ...prev,
      { id: newId, title: 'Documento Adicional', type: 'extra', file: null },
    ]);
    clearPreviousResults();
    setError('');
  };

  const removeSlot = (e, slotId) => {
    e.stopPropagation();
    if (isProcessing || slots.length <= 2) return;
    setSlots(prev => prev.filter(slot => slot.id !== slotId));
    clearPreviousResults();
    setError('');
  };

  const handleDragOver = (e) => {
    e.preventDefault();
  };

  const handleDrop = (e, slotId) => {
    e.preventDefault();
    if (isProcessing) return;
    const file = e.dataTransfer.files[0];
    if (file) {
      setSlotFile(slotId, file);
    }
  };

  const handleFileChange = (e, slotId) => {
    const file = e.target.files[0];
    if (file) {
      setSlotFile(slotId, file);
    }
    e.target.value = '';
  };

  const resetAll = () => {
    nextSlotIdRef.current = 3;
    setSlots(createInitialSlots());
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

  const allSlotsReady = slots.length >= 2 && slots.every(s => s.file !== null);

  const processPDFs = async () => {
    if (!allSlotsReady) {
      setError('Selecione um arquivo PDF em todos os quadros para continuar.');
      return;
    }

    setIsProcessing(true);
    setProgress(5);
    setStatusMessage('Lendo os arquivos PDF...');
    setResults([]);
    setZipBlob(null);
    setError('');

    try {
      // 1. Carregar todos os PDFs na memória na ordem dos quadros (1, 2, 3, 4...)
      const loadedSlots = [];
      for (let idx = 0; idx < slots.length; idx++) {
        const buffer = await slots[idx].file.arrayBuffer();
        const pdfDoc = await pdfjsLib.getDocument({ data: buffer.slice(0) }).promise;
        loadedSlots.push({
          slotNumber: idx + 1,
          buffer,
          pdfDoc,
          pagesText: [],
          nomesPaginasBase: {},
          libDoc: null,
        });
      }

      setProgress(15);
      setStatusMessage('Analisando páginas dos documentos...');

      // 2. Extrair texto de todas as páginas de todos os quadros e identificar os nomes dos funcionários
      const ordemNomes = new Set();
      const totalPagesAll = loadedSlots.reduce((sum, s) => sum + s.pdfDoc.numPages, 0);
      let processedPages = 0;
      const holeriteRegex = /Empregado\.:\s*\d+\s*-\s*([\w\s.À-ÿ-]+?)\s+Admissão/g;

      for (let slotIdx = 0; slotIdx < loadedSlots.length; slotIdx++) {
        const slotData = loadedSlots[slotIdx];
        const totalPages = slotData.pdfDoc.numPages;

        for (let i = 1; i <= totalPages; i++) {
          const text = await getPageText(slotData.pdfDoc, i);
          slotData.pagesText.push({ index: i - 1, text });

          holeriteRegex.lastIndex = 0;
          let match;
          const seenOnPage = new Set();
          while ((match = holeriteRegex.exec(text)) !== null) {
            const nome = match[1].trim();
            if (seenOnPage.has(nome)) continue;
            seenOnPage.add(nome);
            ordemNomes.add(nome);

            if (slotIdx === 0) {
              if (!slotData.nomesPaginasBase[nome]) {
                slotData.nomesPaginasBase[nome] = [i - 1];
              } else {
                slotData.nomesPaginasBase[nome].push(i - 1);
              }
            }
          }

          processedPages++;
          setProgress(15 + Math.round((processedPages / totalPagesAll) * 45));
        }
      }

      const nomesEncontrados = Array.from(ordemNomes);
      if (nomesEncontrados.length === 0) {
        throw new Error('Nenhum nome de funcionário foi encontrado nos holerites. Verifique se o formato está correto.');
      }

      setProgress(60);
      setStatusMessage('Montando PDFs individuais na ordem dos quadros...');

      // 3. Carregar todos os PDFs com pdf-lib para fatiar/mesclar
      for (const slotData of loadedSlots) {
        slotData.libDoc = await PDFDocument.load(slotData.buffer);
      }

      const zip = new JSZip();
      const processResults = [];

      // 4. Para cada funcionário, juntar na ordem exata: Quadro 1 + Quadro 2 + Quadro 3 + ...
      const totalNomes = nomesEncontrados.length;
      for (let index = 0; index < totalNomes; index++) {
        const nome = nomesEncontrados[index];
        const finalPdf = await PDFDocument.create();
        const quadrosEncontrados = [];

        for (let slotIdx = 0; slotIdx < loadedSlots.length; slotIdx++) {
          const slotData = loadedSlots[slotIdx];
          let matchingPages = [];

          if (slotIdx === 0) {
            matchingPages = slotData.nomesPaginasBase[nome] || [];
          } else {
            for (const page of slotData.pagesText) {
              if (page.text.includes(nome)) {
                matchingPages.push(page.index);
              }
            }
          }

          if (matchingPages.length > 0) {
            const pagesCopied = await finalPdf.copyPages(slotData.libDoc, matchingPages);
            pagesCopied.forEach(page => finalPdf.addPage(page));
            quadrosEncontrados.push(slotData.slotNumber);
          }
        }

        // Considera "com comprovante" se encontrou em algum quadro além do Quadro 1
        const temComplemento = quadrosEncontrados.some(num => num > 1);

        // Salvar PDF final do funcionário
        const pdfBytes = await finalPdf.save();

        // Nome de arquivo limpo/seguro
        const nomeArquivoSeguro = nome.replace(/[^a-zA-Z0-9\s_]/g, '').trim();
        const nomeFinalArquivo = temComplemento
          ? `${nomeArquivoSeguro}.pdf`
          : `_Sem_comprovante_${nomeArquivoSeguro}.pdf`;

        // Adicionar ao ZIP
        zip.file(nomeFinalArquivo, pdfBytes);

        processResults.push({
          nome,
          encontrado: temComplemento,
          quadrosEncontrados,
          arquivo: nomeFinalArquivo,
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

  const renderSlotIcon = (type) => {
    if (type === 'holerite') return <Receipt className="drop-icon" size={48} />;
    if (type === 'comprovante') return <CreditCard className="drop-icon" size={48} />;
    return <FilePlus2 className="drop-icon" size={48} />;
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
          {slots.map((slot, idx) => (
            <div
              key={slot.id}
              className={`drop-zone ${slot.file ? 'completed' : ''}`}
              onDragOver={handleDragOver}
              onDrop={(e) => handleDrop(e, slot.id)}
              onClick={() => !isProcessing && inputRefs.current[slot.id]?.click()}
            >
              {idx >= 2 && (
                <button
                  type="button"
                  className="slot-delete-btn"
                  onClick={(e) => removeSlot(e, slot.id)}
                  disabled={isProcessing}
                  title="Remover este quadro"
                >
                  <Trash2 size={16} />
                </button>
              )}

              <input
                type="file"
                accept=".pdf"
                style={{ display: 'none' }}
                ref={(el) => { inputRefs.current[slot.id] = el; }}
                onChange={(e) => handleFileChange(e, slot.id)}
                disabled={isProcessing}
              />

              {renderSlotIcon(slot.type)}
              <h3>{`${idx + 1}. ${slot.title}`}</h3>
              <p>Arraste o arquivo PDF aqui ou clique para selecionar</p>

              {slot.file && (
                <div className="file-info" onClick={(e) => e.stopPropagation()}>
                  <div className="file-info-label">
                    <FileText size={16} style={{ flexShrink: 0 }} />
                    <span className="file-info-name" title={slot.file.name}>{slot.file.name}</span>
                    <span className="file-info-size">({(slot.file.size / 1024).toFixed(1)} KB)</span>
                  </div>
                  <button
                    type="button"
                    className="file-remove-btn"
                    onClick={(e) => clearSlotFile(e, slot.id)}
                    disabled={isProcessing}
                    title="Remover arquivo"
                  >
                    <X size={15} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="add-pair-wrapper">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={addSlot}
            disabled={isProcessing}
            id="btn-adicionar-quadro"
          >
            <Plus size={18} />
            Adicionar novo quadro
          </button>
        </div>

        <div className="actions">
          {(!results.length && !isProcessing) ? (
            <button
              className="btn btn-primary"
              onClick={processPDFs}
              disabled={!allSlotsReady}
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
                  {slots.length === 2 ? (
                    <span className={`badge ${result.encontrado ? 'badge-success' : 'badge-warning'}`}>
                      {result.encontrado ? 'Comprovante OK' : 'Sem Comprovante'}
                    </span>
                  ) : (
                    <span className={`badge ${result.encontrado ? 'badge-success' : 'badge-warning'}`}>
                      {result.encontrado
                        ? `Quadros: ${result.quadrosEncontrados.join(' + ')}`
                        : 'Sem Comprovante'}
                    </span>
                  )}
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
