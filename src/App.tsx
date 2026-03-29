/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useDropzone } from 'react-dropzone';
import ReactCrop, { type Crop, centerCrop, makeAspectCrop, PixelCrop } from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
import { GoogleGenAI } from "@google/genai";
import { 
  Upload, 
  Sparkles, 
  Download, 
  Image as ImageIcon, 
  X, 
  Loader2, 
  RefreshCw,
  Maximize2,
  Minimize2,
  Settings2,
  FileDown,
  Crop as CropIcon,
  SlidersHorizontal,
  Check,
  Undo,
  Redo,
  Palette,
  ChevronRight,
  ChevronLeft
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from './lib/utils';

// Initialize Gemini AI
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' });

const FILTERS = [
  { name: 'None', value: 'none' },
  { name: 'Grayscale', value: 'grayscale(100%)' },
  { name: 'Sepia', value: 'sepia(100%)' },
  { name: 'Vivid', value: 'saturate(150%)' },
  { name: 'Noir', value: 'grayscale(100%) contrast(150%)' },
  { name: 'Warm', value: 'sepia(30%) saturate(140%)' },
  { name: 'Cool', value: 'hue-rotate(30deg) saturate(120%)' },
];

const getCroppedImg = async (imageSrc: string, pixelCrop: any): Promise<string> => {
  const image = new Image();
  image.src = imageSrc;
  await new Promise((resolve) => (image.onload = resolve));

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  if (!ctx) return '';

  canvas.width = pixelCrop.width;
  canvas.height = pixelCrop.height;

  ctx.drawImage(
    image,
    pixelCrop.x,
    pixelCrop.y,
    pixelCrop.width,
    pixelCrop.height,
    0,
    0,
    pixelCrop.width,
    pixelCrop.height
  );

  return canvas.toDataURL('image/jpeg');
};

interface BatchImageState {
  originals: string[];
  transformeds: string[];
  isLoading: boolean;
  error: string | null;
  currentIndex: number;
  selectedFilter: string;
  undoStack: string[][];
  redoStack: string[][];
}

interface GeneratorState {
  prompt: string;
  result: string | null;
  isLoading: boolean;
  error: string | null;
}

interface ResizeState {
  file: File | null;
  preview: string | null;
  width: number;
  height: number;
  targetSizeKB: number;
  isProcessing: boolean;
  result: string | null;
  resultSizeKB: number;
  originalSizeKB: number;
}

export default function App() {
  const [view, setView] = useState<'editor' | 'resizer' | 'generator'>('editor');
  
  // Editor State
  const [imageState, setImageState] = useState<BatchImageState>({
    originals: [],
    transformeds: [],
    isLoading: false,
    error: null,
    currentIndex: 0,
    selectedFilter: 'none',
    undoStack: [],
    redoStack: []
  });
  const [customPrompt, setCustomPrompt] = useState('');
  const [activeTab, setActiveTab] = useState<'upload' | 'result'>('upload');

  // Cropping State
  const [isCropping, setIsCropping] = useState(false);
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<PixelCrop>();
  const imgRef = useRef<HTMLImageElement>(null);

  // Generator State
  const [generatorState, setGeneratorState] = useState<GeneratorState>({
    prompt: '',
    result: null,
    isLoading: false,
    error: null
  });

  // Resizer State
  const [resizeState, setResizeState] = useState<ResizeState>({
    file: null,
    preview: null,
    width: 0,
    height: 0,
    targetSizeKB: 500,
    isProcessing: false,
    result: null,
    resultSizeKB: 0,
    originalSizeKB: 0
  });

  // Editor Dropzone
  const onDropEditor = useCallback((acceptedFiles: File[]) => {
    if (acceptedFiles.length > 0) {
      const readers = acceptedFiles.map(file => {
        return new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = (e) => resolve(e.target?.result as string);
          reader.readAsDataURL(file);
        });
      });

      Promise.all(readers).then(results => {
        setImageState(prev => ({
          ...prev,
          originals: results,
          transformeds: [],
          error: null,
          currentIndex: 0,
          undoStack: [],
          redoStack: []
        }));
        setActiveTab('upload');
      });
    }
  }, []);

  const { getRootProps: getRootPropsEditor, getInputProps: getInputPropsEditor, isDragActive: isDragActiveEditor, open: openEditor } = useDropzone({
    onDrop: onDropEditor,
    accept: { 'image/jpeg': [], 'image/png': [], 'image/webp': [] },
    multiple: true,
    noClick: true
  } as any);

  // Resizer Dropzone
  const onDropResizer = useCallback((acceptedFiles: File[]) => {
    const file = acceptedFiles[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          setResizeState(prev => ({
            ...prev,
            file,
            preview: e.target?.result as string,
            width: img.width,
            height: img.height,
            result: null,
            originalSizeKB: Math.round(file.size / 1024)
          }));
        };
        img.src = e.target?.result as string;
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const { getRootProps: getRootPropsResizer, getInputProps: getInputPropsResizer, isDragActive: isDragActiveResizer } = useDropzone({
    onDrop: onDropResizer,
    accept: { 'image/jpeg': [], 'image/png': [], 'image/webp': [] },
    multiple: false
  } as any);
  
  const transformImage = async () => {
    if (imageState.originals.length === 0) return;

    setImageState(prev => ({ ...prev, isLoading: true, error: null }));
    
    try {
      const results: string[] = [];
      
      for (const original of imageState.originals) {
        const base64Data = original.split(',')[1];
        const mimeType = original.split(';')[0].split(':')[1];

        const prompt = `
          You are a professional product photographer and image editor. 
          Transform this basic product photo into a professional studio-quality image with perfect lighting and a clean background. 
          Focus on making it look like it was shot in a high-end studio. 
          Ensure the product itself remains recognizable and accurate, but enhance its appearance, reflections, and shadows.
          ${customPrompt ? `Follow this additional customization: ${customPrompt}` : 'Use a clean, minimalist studio background that complements the product.'}
        `;

        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash-image',
          contents: {
            parts: [
              { inlineData: { data: base64Data, mimeType } },
              { text: prompt }
            ]
          }
        });

        let transformedUrl = null;
        for (const part of response.candidates?.[0]?.content?.parts || []) {
          if (part.inlineData) {
            transformedUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
            break;
          }
        }

        if (transformedUrl) {
          results.push(transformedUrl);
        }
      }

      if (results.length > 0) {
        setImageState(prev => ({ ...prev, transformeds: results, isLoading: false }));
        setActiveTab('result');
      } else {
        throw new Error("No images were generated. Please try again.");
      }
    } catch (error) {
      console.error("Transformation error:", error);
      setImageState(prev => ({ 
        ...prev, 
        isLoading: false, 
        error: error instanceof Error ? error.message : "Failed to transform images" 
      }));
    }
  };

  const generateImage = async () => {
    if (!generatorState.prompt) return;
    setGeneratorState(prev => ({ ...prev, isLoading: true, error: null }));

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash-image',
        contents: {
          parts: [{ text: generatorState.prompt }]
        },
        config: {
          imageConfig: {
            aspectRatio: "1:1"
          }
        }
      });

      let generatedUrl = null;
      for (const part of response.candidates?.[0]?.content?.parts || []) {
        if (part.inlineData) {
          generatedUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
          break;
        }
      }

      if (generatedUrl) {
        setGeneratorState(prev => ({ ...prev, result: generatedUrl, isLoading: false }));
      } else {
        throw new Error("Failed to generate image.");
      }
    } catch (error) {
      console.error("Generation error:", error);
      setGeneratorState(prev => ({ 
        ...prev, 
        isLoading: false, 
        error: error instanceof Error ? error.message : "Failed to generate image" 
      }));
    }
  };

  const processResize = async () => {
    if (!resizeState.preview) return;
    setResizeState(prev => ({ ...prev, isProcessing: true }));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const img = new Image();

    img.onload = () => {
      canvas.width = resizeState.width;
      canvas.height = resizeState.height;
      ctx?.drawImage(img, 0, 0, resizeState.width, resizeState.height);

      // Compression logic
      let quality = 0.9;
      let dataUrl = canvas.toDataURL('image/jpeg', quality);
      let sizeKB = (dataUrl.length * (3/4)) / 1024;

      // Iterative compression to hit target size
      if (sizeKB > resizeState.targetSizeKB) {
        while (sizeKB > resizeState.targetSizeKB && quality > 0.1) {
          quality -= 0.05;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          sizeKB = (dataUrl.length * (3/4)) / 1024;
        }
      }

      setResizeState(prev => ({
        ...prev,
        isProcessing: false,
        result: dataUrl,
        resultSizeKB: Math.round(sizeKB)
      }));
    };
    img.src = resizeState.preview;
  };

  const downloadImage = async (url: string, name: string, filter: string = 'none') => {
    if (filter === 'none') {
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    // Apply filter via canvas
    const img = new Image();
    img.src = url;
    await new Promise((resolve) => (img.onload = resolve));

    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.filter = filter;
      ctx.drawImage(img, 0, 0);
      const filteredUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = filteredUrl;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  const onImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { width, height } = e.currentTarget;
    const initialCrop = centerCrop(
      makeAspectCrop(
        {
          unit: '%',
          width: 90,
        },
        1,
        width,
        height
      ),
      width,
      height
    );
    setCrop(initialCrop);
  };

  const saveCrop = async () => {
    if (completedCrop && imgRef.current) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const scaleX = imgRef.current.naturalWidth / imgRef.current.width;
      const scaleY = imgRef.current.naturalHeight / imgRef.current.height;

      canvas.width = completedCrop.width;
      canvas.height = completedCrop.height;

      ctx.drawImage(
        imgRef.current,
        completedCrop.x * scaleX,
        completedCrop.y * scaleY,
        completedCrop.width * scaleX,
        completedCrop.height * scaleY,
        0,
        0,
        completedCrop.width,
        completedCrop.height
      );

      const croppedImage = canvas.toDataURL('image/jpeg');
      
      const newOriginals = [...imageState.originals];
      newOriginals[imageState.currentIndex] = croppedImage;
      
      setImageState(prev => ({
        ...prev,
        originals: newOriginals,
        transformeds: [], // Reset transformed if original changes
        undoStack: [...prev.undoStack, prev.originals],
        redoStack: [] // Clear redo stack on new action
      }));
      setIsCropping(false);
    }
  };

  const undoCrop = () => {
    if (imageState.undoStack.length === 0) return;
    
    setImageState(prev => {
      const previousOriginals = prev.undoStack[prev.undoStack.length - 1];
      const newUndoStack = prev.undoStack.slice(0, -1);
      
      return {
        ...prev,
        originals: previousOriginals,
        transformeds: [],
        undoStack: newUndoStack,
        redoStack: [...prev.redoStack, prev.originals]
      };
    });
  };

  const redoCrop = () => {
    if (imageState.redoStack.length === 0) return;
    
    setImageState(prev => {
      const nextOriginals = prev.redoStack[prev.redoStack.length - 1];
      const newRedoStack = prev.redoStack.slice(0, -1);
      
      return {
        ...prev,
        originals: nextOriginals,
        transformeds: [],
        undoStack: [...prev.undoStack, prev.originals],
        redoStack: newRedoStack
      };
    });
  };

  const downloadAll = async () => {
    for (let i = 0; i < imageState.transformeds.length; i++) {
      await downloadImage(
        imageState.transformeds[i], 
        `transformed-product-${i + 1}.png`,
        imageState.selectedFilter
      );
    }
  };

  const resetEditor = () => {
    setImageState({
      originals: [],
      transformeds: [],
      isLoading: false,
      error: null,
      currentIndex: 0,
      selectedFilter: 'none',
      undoStack: [],
      redoStack: []
    });
    setCustomPrompt('');
    setActiveTab('upload');
    setIsCropping(false);
  };

  const resetGenerator = () => {
    setGeneratorState({
      prompt: '',
      result: null,
      isLoading: false,
      error: null
    });
  };

  const resetResizer = () => {
    setResizeState({
      file: null,
      preview: null,
      width: 0,
      height: 0,
      targetSizeKB: 500,
      isProcessing: false,
      result: null,
      resultSizeKB: 0,
      originalSizeKB: 0
    });
  };

  return (
    <div className="min-h-screen bg-brand-bg text-brand-text-primary font-sans selection:bg-brand-primary/30">
      {/* Header */}
      <header className="border-b border-brand-border bg-black/50 backdrop-blur-xl z-50 py-6">
        <div className="max-w-5xl mx-auto px-6 flex flex-col items-center gap-6">
          <div className="flex items-center justify-between w-full">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-gradient-to-br from-brand-primary to-brand-secondary rounded-xl flex items-center justify-center shadow-lg shadow-brand-primary/20">
                <Sparkles className="w-6 h-6 text-black" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight">Vyxora AI</h1>
                <p className="text-[10px] text-brand-text-secondary uppercase tracking-widest font-medium">Professional Image Suite</p>
              </div>
            </div>

            <div className="flex items-center gap-4">
              {(view === 'editor' ? imageState.originals.length > 0 : view === 'resizer' ? resizeState.preview : generatorState.result) && (
                <button 
                  onClick={view === 'editor' ? resetEditor : view === 'resizer' ? resetResizer : resetGenerator}
                  className="text-sm font-medium text-brand-text-secondary hover:text-brand-text-primary transition-all duration-300 flex items-center gap-2 hover:scale-105 hover:shadow-brand-glow-strong"
                >
                  <RefreshCw className="w-4 h-4" />
                  Reset
                </button>
              )}
            </div>
          </div>
          
          <div className="flex items-center gap-2 bg-white/5 p-1 rounded-xl">
            <button 
              onClick={() => setView('editor')}
              className={cn(
                "px-6 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all duration-300 border border-brand-primary/10 shadow-[0_0_5px_rgba(139,92,246,0.05)] hover:scale-105",
                view === 'editor' 
                  ? "bg-gradient-to-r from-brand-primary to-brand-secondary text-white shadow-brand-glow border-brand-primary" 
                  : "text-brand-text-secondary hover:text-brand-text-primary hover:border-brand-primary/30 hover:shadow-brand-glow-strong"
              )}
            >
              Studio Editor
            </button>
            <button 
              onClick={() => setView('generator')}
              className={cn(
                "px-6 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all duration-300 border border-brand-primary/10 shadow-[0_0_5px_rgba(139,92,246,0.05)] hover:scale-105",
                view === 'generator' 
                  ? "bg-gradient-to-r from-brand-primary to-brand-secondary text-white shadow-brand-glow border-brand-primary" 
                  : "text-brand-text-secondary hover:text-brand-text-primary hover:border-brand-primary/30 hover:shadow-brand-glow-strong"
              )}
            >
              Image Generator
            </button>
            <button 
              onClick={() => setView('resizer')}
              className={cn(
                "px-6 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all duration-300 border border-brand-primary/10 shadow-[0_0_5px_rgba(139,92,246,0.05)] hover:scale-105",
                view === 'resizer' 
                  ? "bg-gradient-to-r from-brand-primary to-brand-secondary text-white shadow-brand-glow border-brand-primary" 
                  : "text-brand-text-secondary hover:text-brand-text-primary hover:border-brand-primary/30 hover:shadow-brand-glow-strong"
              )}
            >
              Image Resizer
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-12">
        <AnimatePresence mode="wait">
          {view === 'editor' ? (
            <motion.div 
              key="editor-view"
              {...getRootPropsEditor()}
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 20 }}
              className="grid lg:grid-cols-[1fr,400px] gap-12 items-start"
            >
              <input {...getInputPropsEditor()} />
              {/* Editor Content */}
              <div className="space-y-8">
                <AnimatePresence mode="wait">
                  {imageState.originals.length === 0 ? (
                    <motion.div
                      key="upload-zone-editor"
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.95 }}
                      onClick={openEditor}
                      className={cn(
                        "relative aspect-[4/3] rounded-3xl border-2 border-dashed transition-all duration-500 cursor-pointer group overflow-hidden glass",
                        isDragActiveEditor 
                          ? "border-brand-primary bg-brand-primary/5" 
                          : "hover:border-brand-primary/20 hover:bg-white/[0.04]"
                      )}
                    >
                      <div className="absolute inset-0 flex flex-col items-center justify-center p-12 text-center">
                        <div className="w-20 h-20 rounded-full bg-white/5 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform duration-500">
                          <Upload className="w-10 h-10 text-brand-text-secondary group-hover:text-brand-primary transition-colors" />
                        </div>
                        <h3 className="text-2xl font-semibold mb-2">Upload product photos</h3>
                        <p className="text-brand-text-secondary max-w-sm">
                          Batch transform your product photos into professional studio shots
                        </p>
                      </div>
                    </motion.div>
                  ) : (
                    <motion.div
                      key="preview-zone-editor"
                      initial={{ opacity: 0, scale: 0.95 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="flex flex-col items-center space-y-6 w-full"
                    >
                      <div className="flex items-center justify-between w-full">
                        <div className="flex bg-white/5 p-1.5 rounded-2xl w-fit">
                          <button 
                            onClick={() => setActiveTab('upload')}
                            className={cn(
                              "px-6 py-2.5 rounded-xl text-sm font-semibold transition-all duration-300",
                              activeTab === 'upload' ? "bg-white text-black shadow-xl" : "text-white/60 hover:text-white"
                            )}
                          >
                            Original
                          </button>
                          <button 
                            onClick={() => imageState.transformeds.length > 0 && setActiveTab('result')}
                            disabled={imageState.transformeds.length === 0}
                            className={cn(
                              "px-6 py-2.5 rounded-xl text-sm font-semibold transition-all duration-300 flex items-center gap-2",
                              activeTab === 'result' ? "bg-white text-black shadow-xl" : "text-white/60 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed"
                            )}
                          >
                            Transformed
                            {imageState.transformeds.length > 0 && <Sparkles className="w-4 h-4" />}
                          </button>
                        </div>

                        {imageState.originals.length > 1 && (
                          <div className="flex items-center gap-4 bg-white/5 px-4 py-2 rounded-xl">
                            <button 
                              onClick={() => setImageState(prev => ({ ...prev, currentIndex: Math.max(0, prev.currentIndex - 1) }))}
                              disabled={imageState.currentIndex === 0}
                              className="text-brand-text-secondary hover:text-brand-text-primary disabled:opacity-20"
                            >
                              Previous
                            </button>
                            <span className="text-xs font-bold text-brand-primary">
                              {imageState.currentIndex + 1} / {imageState.originals.length}
                            </span>
                            <button 
                              onClick={() => setImageState(prev => ({ ...prev, currentIndex: Math.min(imageState.originals.length - 1, prev.currentIndex + 1) }))}
                              disabled={imageState.currentIndex === imageState.originals.length - 1}
                              className="text-brand-text-secondary hover:text-brand-text-primary disabled:opacity-20"
                            >
                              Next
                            </button>
                          </div>
                        )}
                      </div>

                      <div 
                        className="relative rounded-3xl overflow-hidden glass aspect-[4/3] w-full"
                      >
                        {/* Crop & History Controls */}
                        {activeTab === 'upload' && !isCropping && imageState.originals.length > 0 && (
                          <div className="absolute top-4 right-4 z-20 flex gap-2">
                            {(imageState.undoStack.length > 0 || imageState.redoStack.length > 0) && (
                              <div className="flex gap-1 bg-black/60 backdrop-blur-md border border-white/20 rounded-full p-1">
                                <button
                                  onClick={undoCrop}
                                  disabled={imageState.undoStack.length === 0}
                                  className="p-1.5 text-white hover:text-brand-primary disabled:opacity-30 disabled:hover:text-white transition-all duration-300 hover:scale-110 hover:shadow-brand-glow-strong"
                                  title="Undo Last Crop"
                                >
                                  <Undo className="w-4 h-4" />
                                </button>
                                <div className="w-[1px] h-4 bg-white/10 self-center" />
                                <button
                                  onClick={redoCrop}
                                  disabled={imageState.redoStack.length === 0}
                                  className="p-1.5 text-white hover:text-brand-primary disabled:opacity-30 disabled:hover:text-white transition-all duration-300 hover:scale-110 hover:shadow-brand-glow-strong"
                                  title="Redo Crop"
                                >
                                  <Redo className="w-4 h-4" />
                                </button>
                              </div>
                            )}
                            <button
                              onClick={() => setIsCropping(true)}
                              className="p-2 bg-black/60 backdrop-blur-md border border-white/20 rounded-full text-white hover:bg-white hover:text-black transition-all duration-300 hover:scale-110 hover:shadow-brand-glow-strong"
                              title="Crop Image"
                            >
                              <CropIcon className="w-5 h-5" />
                            </button>
                          </div>
                        )}

                        <AnimatePresence mode="wait">
                          {isCropping ? (
                            <motion.div
                              key="cropper-container"
                              initial={{ opacity: 0 }}
                              animate={{ opacity: 1 }}
                              exit={{ opacity: 0 }}
                              className="relative w-full h-full flex flex-col items-center justify-center bg-black/90 p-8"
                            >
                              <div className="relative max-w-full max-h-full overflow-auto">
                                <ReactCrop
                                  crop={crop}
                                  onChange={(c) => setCrop(c)}
                                  onComplete={(c) => setCompletedCrop(c)}
                                  aspect={1}
                                >
                                  <img
                                    ref={imgRef}
                                    src={imageState.originals[imageState.currentIndex]}
                                    onLoad={onImageLoad}
                                    alt="Crop"
                                    className="max-h-[60vh] object-contain"
                                  />
                                </ReactCrop>
                              </div>
                              <div className="mt-8 flex items-center gap-4 z-30">
                                <button
                                  onClick={() => setIsCropping(false)}
                                  className="px-6 py-2 bg-white/10 backdrop-blur-md border border-white/20 rounded-xl text-white text-sm font-bold hover:bg-white/20 transition-all duration-300 hover:scale-105 hover:shadow-brand-glow-strong"
                                >
                                  Cancel
                                </button>
                                <button
                                  onClick={saveCrop}
                                  className="px-8 py-2 bg-gradient-to-r from-brand-primary to-brand-secondary text-white rounded-xl text-sm font-bold transition-all duration-300 flex items-center gap-2 shadow-brand-glow hover:shadow-brand-glow-strong hover:scale-105"
                                >
                                  <Check className="w-4 h-4" />
                                  Apply Crop
                                </button>
                              </div>
                            </motion.div>
                          ) : activeTab === 'upload' ? (
                            <motion.img
                              key={`original-img-${imageState.currentIndex}`}
                              initial={{ opacity: 0 }}
                              animate={{ opacity: 1 }}
                              exit={{ opacity: 0 }}
                              src={imageState.originals[imageState.currentIndex]}
                              alt="Original"
                              className="w-full h-full object-contain"
                              style={{ filter: imageState.selectedFilter }}
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <motion.div
                              key={`result-img-container-${imageState.currentIndex}`}
                              initial={{ opacity: 0 }}
                              animate={{ opacity: 1 }}
                              exit={{ opacity: 0 }}
                              className="w-full h-full"
                            >
                              {imageState.transformeds[imageState.currentIndex] && (
                                <img
                                  src={imageState.transformeds[imageState.currentIndex]}
                                  alt="Transformed"
                                  className="w-full h-full object-contain"
                                  style={{ filter: imageState.selectedFilter }}
                                  referrerPolicy="no-referrer"
                                />
                              )}
                            </motion.div>
                          )}
                        </AnimatePresence>

                        {imageState.isLoading && (
                          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex flex-col items-center justify-center z-10">
                            <Loader2 className="w-16 h-16 text-brand-primary animate-spin" />
                            <p className="mt-6 text-lg font-medium animate-pulse">
                              Batch processing {imageState.originals.length} images...
                            </p>
                          </div>
                        )}
                      </div>

                      {activeTab === 'result' && imageState.transformeds.length > 0 && (
                        <div className="flex justify-end gap-4">
                          <button 
                            onClick={() => downloadImage(imageState.transformeds[imageState.currentIndex], `transformed-product-${imageState.currentIndex + 1}.png`, imageState.selectedFilter)}
                            className="flex items-center gap-2 px-6 py-3 bg-white/5 border border-brand-border text-white rounded-xl font-bold hover:bg-white/10 transition-all duration-300 hover:scale-105 hover:shadow-brand-glow-strong hover:border-brand-primary/30"
                          >
                            <Download className="w-5 h-5" />
                            Download Current
                          </button>
                          <button 
                            onClick={downloadAll}
                            className="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-brand-primary to-brand-secondary text-white rounded-xl font-bold transition-all duration-300 shadow-brand-glow hover:shadow-brand-glow-strong hover:scale-105"
                          >
                            <FileDown className="w-5 h-5" />
                            Download All ({imageState.transformeds.length})
                          </button>
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Editor Sidebar */}
              <div className="space-y-6">
                <div className="p-8 rounded-3xl glass space-y-8">
                  <div className="space-y-4">
                    <label className="text-xs font-bold uppercase tracking-widest text-white/40">Customization Prompt</label>
                    <textarea
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                      placeholder="e.g. Minimalist marble background, soft morning light..."
                      className="w-full h-32 bg-black border border-brand-border rounded-2xl p-4 text-sm focus:outline-none focus:border-brand-primary/50 transition-colors resize-none"
                    />
                  </div>

                  {/* Filters Section */}
                  <div className="space-y-4 pt-4 border-t border-brand-border">
                    <div className="flex items-center gap-2 text-sm font-medium text-brand-text-secondary">
                      <SlidersHorizontal className="w-4 h-4" />
                      <span>Image Filters</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {FILTERS.map((filter) => (
                        <button
                          key={filter.name}
                          onClick={() => setImageState(prev => ({ ...prev, selectedFilter: filter.value }))}
                          className={cn(
                            "px-3 py-2 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all duration-300 border hover:scale-105",
                            imageState.selectedFilter === filter.value
                              ? "bg-gradient-to-r from-brand-primary to-brand-secondary text-white border-brand-primary shadow-brand-glow"
                              : "bg-white/5 text-brand-text-secondary border-brand-border hover:bg-white/10 hover:border-brand-primary/20 hover:shadow-brand-glow-strong"
                          )}
                        >
                          {filter.name}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Preset Prompts */}
                  <div className="space-y-4 pt-4 border-t border-brand-border">
                    <label className="text-xs font-bold uppercase tracking-widest text-brand-text-secondary">Preset Styles</label>
                    <div className="flex flex-wrap gap-2">
                      {['Luxury', 'Casual', 'Playful', 'Cinematic'].map((style) => (
                        <button
                          key={style}
                          onClick={() => setCustomPrompt(prev => prev ? `${prev}, ${style}` : style)}
                          className="px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider bg-white/5 text-brand-text-secondary border border-brand-border hover:bg-white/10 hover:text-brand-text-primary transition-all duration-300 hover:scale-105 hover:shadow-brand-glow-strong hover:border-brand-primary/30"
                        >
                          {style}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    onClick={transformImage}
                    disabled={imageState.originals.length === 0 || imageState.isLoading}
                    className={cn(
                      "w-full px-8 py-3.5 mx-auto rounded-2xl font-bold text-base flex items-center justify-center gap-3 transition-all duration-300 relative overflow-hidden group",
                      imageState.originals.length > 0 && !imageState.isLoading
                        ? "bg-gradient-to-r from-brand-primary to-brand-secondary text-white hover:scale-105 active:scale-[0.98] shadow-brand-glow hover:shadow-brand-glow-strong"
                        : "bg-white/5 text-white/20 cursor-not-allowed"
                    )}
                  >
                    {imageState.isLoading ? <Loader2 className="w-6 h-6 animate-spin" /> : <Sparkles className="w-6 h-6" />}
                    {imageState.originals.length > 1 ? `Transform ${imageState.originals.length} Photos` : 'Transform Photo'}
                  </button>
                </div>

                <div className="p-6 rounded-2xl glass border-brand-primary/10">
                  <h4 className="text-sm font-bold text-brand-primary mb-2">Pro Tips</h4>
                  <ul className="text-xs text-brand-text-secondary space-y-2 leading-relaxed list-disc pl-4">
                    <li>Ensure your product is well-centered.</li>
                    <li>Use natural lighting for better AI detection.</li>
                    <li>Describe materials like "walnut wood" or "black marble".</li>
                    <li>Avoid busy backgrounds for cleaner results.</li>
                    <li>Mention specific lighting like "soft box" or "rim light".</li>
                    <li>Keep the product entirely within the frame.</li>
                  </ul>
                </div>

                <div className="p-6 rounded-2xl glass space-y-4">
                  <h4 className="text-sm font-bold text-brand-text-primary">Pro Prompting Guide</h4>
                  <div className="space-y-3">
                    <div className="p-3 rounded-xl bg-white/5 border border-brand-border">
                      <p className="text-[10px] font-bold text-brand-primary uppercase tracking-widest mb-1">Best Practice</p>
                      <p className="text-xs text-brand-text-secondary leading-relaxed">
                        Be specific about environment, lighting, and mood. Use "on top of" or "surrounded by" for placement. 
                        Mention camera angles (e.g., "top-down") and textures (e.g., "brushed metal") for precision.
                      </p>
                    </div>
                    <div className="space-y-2">
                      <p className="text-[10px] font-bold text-brand-text-secondary uppercase tracking-widest">Example Prompts</p>
                      {[
                        "Minimalist marble background, soft morning light, high-end jewelry store vibe",
                        "Rustic wooden table, warm golden hour lighting, cozy cafe atmosphere",
                        "Futuristic neon lighting, dark reflective surface, cyberpunk aesthetic"
                      ].map((prompt, i) => (
                        <button 
                          key={i}
                          onClick={() => setCustomPrompt(prompt)}
                          className="w-full text-left p-2 rounded-lg bg-white/5 hover:bg-white/10 text-[10px] text-brand-text-secondary hover:text-brand-text-primary transition-all duration-300 border border-transparent hover:border-brand-primary/20 hover:scale-[1.02] hover:shadow-brand-glow-strong"
                        >
                          "{prompt}"
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          ) : view === 'generator' ? (
            <motion.div 
              key="generator-view"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="grid lg:grid-cols-[1fr,400px] gap-12 items-start"
            >
              {/* Generator Content */}
              <div className="space-y-8">
                <div className="relative aspect-square rounded-3xl overflow-hidden glass">
                  <AnimatePresence mode="wait">
                    {generatorState.result ? (
                      <motion.img
                        key="generated-img"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        src={generatorState.result}
                        alt="Generated"
                        className="w-full h-full object-contain"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <motion.div
                        key="generator-placeholder"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="absolute inset-0 flex flex-col items-center justify-center p-12 text-center"
                      >
                        <div className="w-20 h-20 rounded-full bg-white/5 flex items-center justify-center mb-6">
                          <ImageIcon className="w-10 h-10 text-brand-text-secondary" />
                        </div>
                        <h3 className="text-2xl font-semibold mb-2 text-brand-text-secondary">Ready to generate</h3>
                        <p className="text-brand-text-secondary/50 max-w-sm">
                          Enter a prompt to create high-quality product or lifestyle images
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {generatorState.isLoading && (
                    <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex flex-col items-center justify-center z-10">
                      <Loader2 className="w-16 h-16 text-brand-primary animate-spin" />
                      <p className="mt-6 text-lg font-medium animate-pulse">Generating your image...</p>
                    </div>
                  )}
                </div>

                {generatorState.result && (
                  <div className="flex justify-end">
                    <button 
                      onClick={() => downloadImage(generatorState.result!, 'generated-image.png')}
                      className="flex items-center gap-2 px-6 py-3 bg-white text-black rounded-xl font-bold hover:bg-white/90 transition-all duration-300 hover:scale-105 hover:shadow-brand-glow-strong"
                    >
                      <Download className="w-5 h-5" />
                      Download Image
                    </button>
                  </div>
                )}
              </div>

              {/* Generator Sidebar */}
              <div className="space-y-6">
                <div className="p-8 rounded-3xl glass space-y-8">
                  <div className="space-y-4">
                    <label className="text-xs font-bold uppercase tracking-widest text-white/40">Image Prompt</label>
                    <textarea
                      value={generatorState.prompt}
                      onChange={(e) => setGeneratorState(prev => ({ ...prev, prompt: e.target.value }))}
                      placeholder="e.g. A high-end luxury watch on a dark obsidian stone with dramatic side lighting..."
                      className="w-full h-40 bg-black border border-brand-border rounded-2xl p-4 text-sm focus:outline-none focus:border-brand-primary/50 transition-colors resize-none"
                    />
                  </div>

                  <button
                    onClick={generateImage}
                    disabled={!generatorState.prompt || generatorState.isLoading}
                    className={cn(
                      "w-full py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 transition-all duration-300 hover:scale-105",
                      generatorState.prompt && !generatorState.isLoading
                        ? "bg-gradient-to-r from-brand-primary to-brand-secondary text-white shadow-brand-glow hover:shadow-brand-glow-strong"
                        : "bg-white/5 text-white/20 cursor-not-allowed"
                    )}
                  >
                    {generatorState.isLoading ? <Loader2 className="w-6 h-6 animate-spin" /> : <Sparkles className="w-6 h-6" />}
                    Generate Image
                  </button>
                </div>

                <div className="p-6 rounded-2xl glass space-y-4">
                  <h4 className="text-sm font-bold text-brand-text-primary">Prompt Examples</h4>
                  <div className="space-y-2">
                    {[
                      "Minimalist skincare bottle on a wet concrete surface with soft shadows",
                      "A pair of designer sneakers floating in a vibrant purple void with motion blur",
                      "Artisanal coffee beans spilling out of a burlap sack on a dark wooden table",
                      "Luxury perfume bottle on a bed of white silk with elegant backlighting"
                    ].map((example, i) => (
                      <button 
                        key={i}
                        onClick={() => setGeneratorState(prev => ({ ...prev, prompt: example }))}
                        className="w-full text-left p-3 rounded-xl bg-white/5 hover:bg-white/10 text-xs text-brand-text-secondary hover:text-brand-text-primary transition-all duration-300 border border-transparent hover:border-brand-primary/20 hover:scale-[1.02] hover:shadow-brand-glow-strong"
                      >
                        "{example}"
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div 
              key="resizer-view"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="grid lg:grid-cols-[1fr,400px] gap-12 items-start"
            >
              {/* Resizer Content */}
              <div className="space-y-8">
                <AnimatePresence mode="wait">
                  {!resizeState.preview ? (
                    <motion.div
                      key="upload-zone-resizer"
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.95 }}
                      {...getRootPropsResizer()}
                      className={cn(
                        "relative aspect-[4/3] rounded-3xl border-2 border-dashed transition-all duration-500 cursor-pointer group overflow-hidden glass",
                        isDragActiveResizer 
                          ? "border-brand-primary bg-brand-primary/5" 
                          : "hover:border-brand-primary/20 hover:bg-white/[0.04]"
                      )}
                    >
                      <input {...getInputPropsResizer()} />
                      <div className="absolute inset-0 flex flex-col items-center justify-center p-12 text-center">
                        <div className="w-20 h-20 rounded-full bg-white/5 flex items-center justify-center mb-6 group-hover:scale-110 transition-transform duration-500">
                          <Maximize2 className="w-10 h-10 text-brand-text-secondary group-hover:text-brand-primary transition-colors" />
                        </div>
                        <h3 className="text-2xl font-semibold mb-2">Upload image to resize</h3>
                        <p className="text-brand-text-secondary max-w-sm">
                          Change dimensions and compress file size with ease
                        </p>
                      </div>
                    </motion.div>
                  ) : (
                    <motion.div
                      key="preview-zone-resizer"
                      initial={{ opacity: 0, scale: 0.95 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="space-y-6"
                    >
                      <div className="relative aspect-[4/3] rounded-3xl overflow-hidden glass">
                        <img
                          src={resizeState.result || resizeState.preview}
                          alt="Preview"
                          className="w-full h-full object-contain"
                          referrerPolicy="no-referrer"
                        />
                        {resizeState.isProcessing && (
                          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex flex-col items-center justify-center z-10">
                            <Loader2 className="w-16 h-16 text-brand-primary animate-spin" />
                            <p className="mt-6 text-lg font-medium animate-pulse">Processing Image...</p>
                          </div>
                        )}
                      </div>

                      {resizeState.result && (
                        <div className="flex items-center justify-between glass p-6 rounded-2xl">
                          <div className="flex gap-8">
                            <div>
                              <p className="text-[10px] font-bold text-brand-text-secondary uppercase tracking-widest">Original</p>
                              <p className="text-lg font-bold text-white/60">{resizeState.originalSizeKB} KB</p>
                            </div>
                            <div>
                              <p className="text-[10px] font-bold text-brand-text-secondary uppercase tracking-widest">New Size</p>
                              <p className="text-2xl font-bold text-brand-primary">{resizeState.resultSizeKB} KB</p>
                            </div>
                          </div>
                          <button 
                            onClick={() => downloadImage(resizeState.result!, 'resized-image.jpg')}
                            className="flex items-center gap-2 px-6 py-3 bg-white text-black rounded-xl font-bold hover:bg-white/90 transition-all duration-300 hover:scale-105 hover:shadow-brand-glow-strong"
                          >
                            <FileDown className="w-5 h-5" />
                            Download Resized
                          </button>
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Resizer Sidebar */}
              <div className="space-y-6">
                <div className="p-8 rounded-3xl glass space-y-8">
                  <div className="flex items-center gap-2 text-brand-primary">
                    <Settings2 className="w-5 h-5" />
                    <h4 className="text-sm font-bold uppercase tracking-wider">Resize Settings</h4>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-text-secondary">Width (px)</label>
                      <input 
                        type="number"
                        value={resizeState.width}
                        onChange={(e) => setResizeState(prev => ({ ...prev, width: parseInt(e.target.value) || 0 }))}
                        className="w-full bg-black border border-brand-border rounded-xl p-3 text-sm focus:border-brand-primary/50 outline-none"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-text-secondary">Height (px)</label>
                      <input 
                        type="number"
                        value={resizeState.height}
                        onChange={(e) => setResizeState(prev => ({ ...prev, height: parseInt(e.target.value) || 0 }))}
                        className="w-full bg-black border border-brand-border rounded-xl p-3 text-sm focus:border-brand-primary/50 outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div className="flex justify-between items-center">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-text-secondary">Target File Size (KB)</label>
                      <span className="text-xs font-bold text-brand-primary">{resizeState.targetSizeKB} KB</span>
                    </div>
                    <input 
                      type="range"
                      min="50"
                      max="2000"
                      step="50"
                      value={resizeState.targetSizeKB}
                      onChange={(e) => setResizeState(prev => ({ ...prev, targetSizeKB: parseInt(e.target.value) }))}
                      className="w-full accent-brand-primary"
                    />
                    <p className="text-[10px] text-white/30 leading-relaxed">
                      Higher compression may reduce image quality to meet the target file size.
                    </p>
                  </div>

                  <button
                    onClick={processResize}
                    disabled={!resizeState.preview || resizeState.isProcessing}
                    className={cn(
                      "w-full py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 transition-all duration-300 hover:scale-105",
                      resizeState.preview && !resizeState.isProcessing
                        ? "bg-gradient-to-r from-brand-primary to-brand-secondary text-white shadow-brand-glow hover:shadow-brand-glow-strong"
                        : "bg-white/5 text-white/20 cursor-not-allowed"
                    )}
                  >
                    {resizeState.isProcessing ? <Loader2 className="w-6 h-6 animate-spin" /> : <Minimize2 className="w-6 h-6" />}
                    Apply Changes
                  </button>
                </div>

                <div className="p-6 rounded-2xl glass">
                  <h4 className="text-sm font-bold text-brand-text-secondary mb-3">Quick Presets</h4>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { l: 'Instagram', w: 1080, h: 1080 },
                      { l: 'Full HD', w: 1920, h: 1080 },
                      { l: 'Thumbnail', w: 480, h: 270 },
                      { l: 'Portrait', w: 1080, h: 1350 }
                    ].map((p) => (
                      <button
                        key={p.l}
                        onClick={() => setResizeState(prev => ({ ...prev, width: p.w, height: p.h }))}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-[10px] font-bold uppercase tracking-tighter text-brand-text-secondary hover:text-brand-text-primary transition-all duration-300 border border-transparent hover:border-brand-primary/20 hover:scale-105 hover:shadow-brand-glow-strong"
                      >
                        {p.l}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes shimmer {
          100% { transform: translateX(100%); }
        }
        .animate-shimmer {
          animation: shimmer 1.5s infinite;
        }
      `}} />
    </div>
  );
}
