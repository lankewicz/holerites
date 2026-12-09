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
  Sun,
  Moon,
  Plus,
  Trash2
} from 'lucide-react';

// Configurando o worker do PDFJS localmente com o Vite (?url)
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const createEmptyPair = (id) => ({
  id,
  holerite: null,
  comprovante: null,
});

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [pairs, setPairs] = useState([createEmptyPair(1)]);
  const nextPairIdRef = useRef(2);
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

  const setPairFile = (pairId, type, file) => {
    if (!isPdfFile(file)) {
      setError('Por favor, envie apenas arquivos PDF.');
      return;
    }
    setPairs(prev =>
      prev.map(pair => (pair.id === pairId ? { ...pair, [type]: file } : pair))
    );
    clearPreviousResults();
    setError('');
  };

  const removePairFile = (e, pairId, type) => {
    e.stopPropagation();
    if (isProcessing) return;
    setPairs(prev =>
      prev.map(pair => (pair.id === pairId ? { ...pair, [type]: null } : pair))
    );
    clearPreviousResults();
  };

  const addPair = () => {
    if (isProcessing) return;
    const newId = nextPairIdRef.current++;
    setPairs(prev => [...prev, createEmptyPair(newId)]);
    clearPreviousResults();
    setError('');
  };

  const removePair = (pairId) => {
    if (isProcessing || pairs.length <= 1) return;
    setPairs(prev => prev.filter(pair => pair.id !== pairId));
    clearPreviousResults();
    setError('');
  };

  const handleDragOver = (e) => {
    e.preventDefault();
  };

  const handleDrop = (e, pairId, type) => {
    e.preventDefault();
    if (isProcessing) return;
    const file = e.dataTransfer.files[0];
    if (file) {
      setPairFile(pairId, type, file);
    }
  };

  const handleFileChange = (e, pairId, type) => {
    const file = e.target.files[0];
    if (file) {
      setPairFile(pairId, type, file);
    }
    e.target.value = '';
  };

  const resetAll = () => {
    nextPairIdRef.current = 2;
    setPairs([createEmptyPair(1)]);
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

  const allPairsReady = pairs.length > 0 && pairs.every(p => p.holerite && p.comprovante);

  const processPDFs = async () => {
    if (!allPairsReady) {
      setError('Selecione o arquivo de holerite e o de comprovante em todos os conjuntos para continuar.');
      return;
    }

    setIsProcessing(true);
    setProgress(5);
    setStatusMessage('Lendo os arquivos PDF...');
    setResults([]);
    setZipBlob(null);
    setError('');

    try {
      // 1. Carregar todos os pares (Holerite + Comprovante) na memória
      const loadedPairs = [];
      for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
        const pair = pairs[pIdx];
        const holeriteBuffer = await pair.holerite.arrayBuffer();
        const comprovanteBuffer = await pair.comprovante.arrayBuffer();

        // Passa uma cópia (slice) do buffer para o PDFJS para evitar que ele seja desconectado pelo Worker
        const holeritePdfDoc = await pdfjsLib.getDocument({ data: holeriteBuffer.slice(0) }).promise;
        const comprovantePdfDoc = await pdfjsLib.getDocument({ data: comprovanteBuffer.slice(0) }).promise;

        loadedPairs.push({
          pairNumber: pIdx + 1,
          holeriteBuffer,
          comprovanteBuffer,
          holeritePdfDoc,
          comprovantePdfDoc,
          nomesPaginasHolerites: {},
          comprovantesTextos: [],
          libHolerite: null,
          libComprovante: null,
        });
      }

      setProgress(15);
      setStatusMessage('Buscando funcionários nos holerites...');

      // 2. Extrair nomes e páginas de cada holerite, mantendo a ordem de aparição
      const ordemNomes = new Set();
      const totalPagesHolerites = loadedPairs.reduce((sum, p) => sum + p.holeritePdfDoc.numPages, 0);
      let processedHoleritePages = 0;

      for (const pairData of loadedPairs) {
        const totalPages = pairData.holeritePdfDoc.numPages;
        for (let i = 1; i <= totalPages; i++) {
          const text = await getPageText(pairData.holeritePdfDoc, i);
          const regex = /Empregado\.:\s*\d+\s*-\s*([\w\s.À-ÿ-]+?)\s+Admissão/g;
          let match;
          const seenOnPage = new Set();
          while ((match = regex.exec(text)) !== null) {
            const nome = match[1].trim();
            if (seenOnPage.has(nome)) continue;
            seenOnPage.add(nome);
            ordemNomes.add(nome);

            if (!pairData.nomesPaginasHolerites[nome]) {
              pairData.nomesPaginasHolerites[nome] = [i - 1];
            } else {
              pairData.nomesPaginasHolerites[nome].push(i - 1);
            }
          }
          processedHoleritePages++;
          setProgress(15 + Math.round((processedHoleritePages / totalPagesHolerites) * 20));
        }
      }

      const nomesEncontrados = Array.from(ordemNomes);
      if (nomesEncontrados.length === 0) {
        throw new Error('Nenhum nome de funcionário foi encontrado nos holerites. Verifique se o formato está correto.');
      }

      setProgress(40);
      setStatusMessage('Analisando comprovantes...');

      // 3. Extrair texto de todas as páginas de cada comprovante (vinculado ao seu par)
      const totalPagesComprovantes = loadedPairs.reduce((sum, p) => sum + p.comprovantePdfDoc.numPages, 0);
      let processedComprovantePages = 0;

      for (const pairData of loadedPairs) {
        const totalPages = pairData.comprovantePdfDoc.numPages;
        for (let i = 1; i <= totalPages; i++) {
          const text = await getPageText(pairData.comprovantePdfDoc, i);
          pairData.comprovantesTextos.push({ index: i - 1, text });
          processedComprovantePages++;
          setProgress(40 + Math.round((processedComprovantePages / totalPagesComprovantes) * 20));
        }
      }

      setProgress(60);
      setStatusMessage('Fazendo o matching e montando novos PDFs...');

      // 4. Carregar todos os PDFs com pdf-lib para fatiar/mesclar
      for (const pairData of loadedPairs) {
        pairData.libHolerite = await PDFDocument.load(pairData.holeriteBuffer);
        pairData.libComprovante = await PDFDocument.load(pairData.comprovanteBuffer);
      }

      const zip = new JSZip();
      const processResults = [];

      // 5. Para cada funcionário, percorrer os pares na ordem:
      //    Holerite 1 -> Comprovante 1 -> Holerite 2 -> Comprovante 2 -> ...
      const totalNomes = nomesEncontrados.length;
      for (let index = 0; index < totalNomes; index++) {
        const nome = nomesEncontrados[index];
        const finalPdf = await PDFDocument.create();
        const pairStatuses = [];

        for (const pairData of loadedPairs) {
          const paginasHolerite = pairData.nomesPaginasHolerites[nome];
          if (!paginasHolerite || paginasHolerite.length === 0) {
            continue;
          }

          // Adicionar páginas do holerite deste par
          const holeritePagesCopied = await finalPdf.copyPages(pairData.libHolerite, paginasHolerite);
          holeritePagesCopied.forEach(page => finalPdf.addPage(page));

          // Localizar comprovante(s) correspondentes dentro do comprovante deste par
          const paginasComprovante = [];
          for (const comp of pairData.comprovantesTextos) {
            if (comp.text.includes(nome)) {
              paginasComprovante.push(comp.index);
            }
          }

          if (paginasComprovante.length > 0) {
            const comprovantePagesCopied = await finalPdf.copyPages(pairData.libComprovante, paginasComprovante);
            comprovantePagesCopied.forEach(page => finalPdf.addPage(page));
          }

          pairStatuses.push({
            pairNumber: pairData.pairNumber,
            encontrado: paginasComprovante.length > 0,
            qtdComprovantes: paginasComprovante.length,
          });
        }

        const todosComprovantesEncontrados = pairStatuses.every(s => s.encontrado);

        // Salvar PDF final do funcionário
        const pdfBytes = await finalPdf.save();

        // Nome de arquivo limpo/seguro
        const nomeArquivoSeguro = nome.replace(/[^a-zA-Z0-9\s_]/g, '').trim();
        const nomeFinalArquivo = todosComprovantesEncontrados
          ? `${nomeArquivoSeguro}.pdf`
          : `_Sem_comprovante_${nomeArquivoSeguro}.pdf`;

        // Adicionar ao ZIP
        zip.file(nomeFinalArquivo, pdfBytes);

        processResults.push({
          nome,
          encontrado: todosComprovantesEncontrados,
          pairStatuses,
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
        <div className="pairs-container">
          {pairs.map((pair, idx) => (
            <div className="pair-section" key={pair.id}>
              {pairs.length > 1 && (
                <div className="pair-header">
                  <span className="pair-title">
                    {idx === 0 ? 'Conjunto 1 (Principal)' : `Conjunto ${idx + 1} (Adicional)`}
                  </span>
                  <button
                    type="button"
                    className="btn-remove-pair"
                    onClick={() => removePair(pair.id)}
                    disabled={isProcessing}
                    title="Remover este conjunto"
                  >
                    <Trash2 size={15} />
                    Remover conjunto
                  </button>
                </div>
              )}

              <div className="drop-grid">
                {/* Holerite do par */}
                <div
                  className={`drop-zone ${pair.holerite ? 'completed' : ''}`}
                  onDragOver={handleDragOver}
                  onDrop={(e) => handleDrop(e, pair.id, 'holerite')}
                  onClick={() => !isProcessing && inputRefs.current[`${pair.id}-holerite`]?.click()}
                >
                  <input
                    type="file"
                    accept=".pdf"
                    style={{ display: 'none' }}
                    ref={(el) => { inputRefs.current[`${pair.id}-holerite`] = el; }}
                    onChange={(e) => handleFileChange(e, pair.id, 'holerite')}
                    disabled={isProcessing}
                  />
                  <Receipt className="drop-icon" size={48} />
                  <h3>
                    {pairs.length === 1
                      ? '1. Arquivo de Holerites'
                      : `Holerites — Conjunto ${idx + 1}`}
                  </h3>
                  <p>Arraste o PDF de holerites aqui ou clique para selecionar</p>
                  {pair.holerite && (
                    <div className="file-info" onClick={(e) => e.stopPropagation()}>
                      <div className="file-info-label">
                        <FileText size={16} style={{ flexShrink: 0 }} />
                        <span className="file-info-name" title={pair.holerite.name}>{pair.holerite.name}</span>
                        <span className="file-info-size">({(pair.holerite.size / 1024).toFixed(1)} KB)</span>
                      </div>
                      <button
                        type="button"
                        className="file-remove-btn"
                        onClick={(e) => removePairFile(e, pair.id, 'holerite')}
                        disabled={isProcessing}
                        title="Remover arquivo"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  )}
                </div>

                {/* Comprovante do par */}
                <div
                  className={`drop-zone ${pair.comprovante ? 'completed' : ''}`}
                  onDragOver={handleDragOver}
                  onDrop={(e) => handleDrop(e, pair.id, 'comprovante')}
                  onClick={() => !isProcessing && inputRefs.current[`${pair.id}-comprovante`]?.click()}
                >
                  <input
                    type="file"
                    accept=".pdf"
                    style={{ display: 'none' }}
                    ref={(el) => { inputRefs.current[`${pair.id}-comprovante`] = el; }}
                    onChange={(e) => handleFileChange(e, pair.id, 'comprovante')}
                    disabled={isProcessing}
                  />
                  <CreditCard className="drop-icon" size={48} />
                  <h3>
                    {pairs.length === 1
                      ? '2. Arquivo de Comprovantes'
                      : `Comprovantes — Conjunto ${idx + 1}`}
                  </h3>
                  <p>Arraste o PDF de comprovantes aqui ou clique para selecionar</p>
                  {pair.comprovante && (
                    <div className="file-info" onClick={(e) => e.stopPropagation()}>
                      <div className="file-info-label">
                        <FileText size={16} style={{ flexShrink: 0 }} />
                        <span className="file-info-name" title={pair.comprovante.name}>{pair.comprovante.name}</span>
                        <span className="file-info-size">({(pair.comprovante.size / 1024).toFixed(1)} KB)</span>
                      </div>
                      <button
                        type="button"
                        className="file-remove-btn"
                        onClick={(e) => removePairFile(e, pair.id, 'comprovante')}
                        disabled={isProcessing}
                        title="Remover arquivo"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="add-pair-wrapper">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={addPair}
            disabled={isProcessing}
            id="btn-adicionar-par"
          >
            <Plus size={18} />
            Adicionar mais um conjunto (ex: 13º, Férias)
          </button>
        </div>

        <div className="actions">
          {(!results.length && !isProcessing) ? (
            <button
              className="btn btn-primary"
              onClick={processPDFs}
              disabled={!allPairsReady}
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
              Total com todos comprovantes: {results.filter(r => r.encontrado).length}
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
                  {pairs.length === 1 ? (
                    <span className={`badge ${result.encontrado ? 'badge-success' : 'badge-warning'}`}>
                      {result.encontrado ? 'Comprovante OK' : 'Sem Comprovante'}
                    </span>
                  ) : (
                    result.pairStatuses.map(status => (
                      <span
                        key={status.pairNumber}
                        className={`badge ${status.encontrado ? 'badge-success' : 'badge-warning'}`}
                      >
                        {status.encontrado
                          ? `Conj. ${status.pairNumber}: OK`
                          : `Conj. ${status.pairNumber}: Sem Comprovante`}
                      </span>
                    ))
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
