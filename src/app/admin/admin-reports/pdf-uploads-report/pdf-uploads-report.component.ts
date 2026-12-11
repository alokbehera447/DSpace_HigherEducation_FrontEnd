import { Component, OnInit } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { BehaviorSubject, Observable } from 'rxjs';
import { SearchService } from '../../../core/shared/search/search.service';
import { PaginatedSearchOptions } from '../../../shared/search/models/paginated-search-options.model';
import { Item } from '../../../core/shared/item.model';
import { Bitstream } from '../../../core/shared/bitstream.model';
import { SearchResult } from '../../../shared/search/models/search-result.model';
import { DSpaceObject } from '../../../core/shared/dspace-object.model';
import { DSpaceObjectType } from '../../../core/shared/dspace-object-type.model';
import { getFirstSucceededRemoteDataPayload, getFirstCompletedRemoteData } from '../../../core/shared/operators';
import { BitstreamDataService } from '../../../core/data/bitstream-data.service';
import { CommonModule } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';

interface ReportPdf {
  pdfName: string;
  sizeBytes: number;
  sizeReadable: string;
}

interface ReportItem {
  uploadDate: string;
  fileName: string;
  fileNumber: string;
  pdfs: ReportPdf[];
}

@Component({
  selector: 'ds-pdf-uploads-report',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TranslateModule],
  templateUrl: './pdf-uploads-report.component.html',
  styleUrls: ['./pdf-uploads-report.component.scss']
})
export class PdfUploadsReportComponent implements OnInit {
  filterForm: FormGroup;
  reportData$ = new BehaviorSubject<ReportItem[]>([]);
  loading$ = new BehaviorSubject<boolean>(false);
  
  totalPdfs = 0;
  totalSizeBytes = 0;
  totalSizeReadable = '0 KB';
  hasSearched = false;
  validationMessage = '';

  isExportingPdf = false;

  constructor(
    private fb: FormBuilder,
    private searchService: SearchService,
    private bitstreamService: BitstreamDataService
  ) {}

  ngOnInit(): void {
    const today = new Date().toISOString().substring(0, 10);
    this.filterForm = this.fb.group({
      reportType: ['single', Validators.required],
      singleDate: [today, Validators.required],
      fromDate: [today],
      toDate: [today]
    });
  }

  formatBytes(bytes: number, decimals = 2): string {
    if (!+bytes) return '0 Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
  }

  isDateSelectionValid(): boolean {
    const reportType = this.filterForm?.get('reportType')?.value || 'single';

    if (reportType === 'single') {
      return !!this.filterForm?.get('singleDate')?.value;
    }

    const fromDate = this.filterForm?.get('fromDate')?.value;
    const toDate = this.filterForm?.get('toDate')?.value;

    return !!fromDate && !!toDate && fromDate <= toDate;
  }

  async generateReport() {
    this.validationMessage = '';
    const reportType = this.filterForm.get('reportType')?.value || 'single';

    if (reportType === 'single') {
      const singleDate = this.filterForm.get('singleDate')?.value;
      if (!singleDate) {
        this.validationMessage = 'Please select a date to generate the report.';
        this.loading$.next(false);
        return;
      }
    } else {
      const fromDate = this.filterForm.get('fromDate')?.value;
      const toDate = this.filterForm.get('toDate')?.value;
      if (!fromDate || !toDate) {
        this.validationMessage = 'Please choose both From Date and To Date.';
        this.loading$.next(false);
        return;
      }

      if (fromDate > toDate) {
        this.validationMessage = 'From Date cannot be later than To Date.';
        this.loading$.next(false);
        return;
      }
    }

    this.hasSearched = true;
    this.loading$.next(true);
    this.reportData$.next([]);
    this.totalPdfs = 0;
    this.totalSizeBytes = 0;

    const { singleDate, fromDate, toDate } = this.filterForm.value;

    // Use Z to force UTC boundary matching against DSpace UTC metadata
    const fromTime = reportType === 'single'
      ? new Date(`${singleDate}T00:00:00Z`).getTime()
      : new Date(`${fromDate}T00:00:00Z`).getTime();
    const toTime = reportType === 'single'
      ? new Date(`${singleDate}T23:59:59.999Z`).getTime()
      : new Date(`${toDate}T23:59:59.999Z`).getTime();

    const fromTimeStr = new Date(fromTime).toISOString();
    const toTimeStr = new Date(toTime).toISOString();
    const solrQuery = `dc.date.accessioned_dt:[${fromTimeStr} TO ${toTimeStr}] OR lastModified_dt:[${fromTimeStr} TO ${toTimeStr}]`;

    const rows: ReportItem[] = [];
    let currentPage = 1;
    let totalPages = 1;

    try {
      while (currentPage <= totalPages) {
        // Fetch items page by page to avoid the 1000 items hard limit bug
        const options = new PaginatedSearchOptions({
          query: solrQuery,
          dsoTypes: [DSpaceObjectType.ITEM],
          pagination: {
            id: 'report-search',
            currentPage: currentPage,
            pageSize: 100
          } as any
        });

        const searchResult: any = await this.searchService.search(options).pipe(
          getFirstSucceededRemoteDataPayload()
        ).toPromise();

        if (!searchResult) break;

        totalPages = searchResult.pageInfo?.totalPages || 1;
        const items = searchResult.page.map((res: SearchResult<DSpaceObject>) => res.indexableObject as Item);

        for (const item of items) {
          const uploadDateStr = item.firstMetadataValue('dc.date.accessioned');
          let uploadTime = 0;
          let displayDate: any = 'Unknown';
          
          if (uploadDateStr) {
             uploadTime = new Date(uploadDateStr).getTime();
             displayDate = uploadDateStr;
          } else if (item.lastModified) {
             uploadTime = new Date(item.lastModified).getTime();
             displayDate = item.lastModified; 
             if (displayDate instanceof Date) {
                 displayDate = displayDate.toISOString();
             }
          }

          // Skip if date is invalid (NaN) or zero
          if (isNaN(uploadTime) || uploadTime === 0) {
             continue;
          }
          
          // Filter by JS date correctly using UTC bounds
          if (uploadTime >= fromTime && uploadTime <= toTime) {
            
            // Find ORIGINAL bundle bitstreams
            const bitstreamsRD = await this.bitstreamService.findAllByItemAndBundleName(item, 'ORIGINAL').pipe(
              getFirstCompletedRemoteData()
            ).toPromise();

            if (bitstreamsRD.hasSucceeded && bitstreamsRD.payload) {
              const bitstreams = bitstreamsRD.payload.page;
              const pdfsForThisItem: ReportPdf[] = [];
              
              for (const bit of bitstreams) {
                if (bit.name && bit.name.toLowerCase().endsWith('.pdf')) {
                  pdfsForThisItem.push({
                    pdfName: bit.name,
                    sizeBytes: bit.sizeBytes,
                    sizeReadable: this.formatBytes(bit.sizeBytes)
                  });
                  this.totalSizeBytes += bit.sizeBytes;
                }
              }
              
              if (pdfsForThisItem.length > 0) {
                // Extract metadata
                const fileName = item.firstMetadataValue('dc.file.name') || 'N/A';
                const fileNumber = item.firstMetadataValue('dc.filenumber') || item.firstMetadataValue('dc.case.number') || 'N/A';
                
                rows.push({
                  uploadDate: displayDate,
                  fileName: fileName,
                  fileNumber: fileNumber,
                  pdfs: pdfsForThisItem
                });
              }
            }
          }
        }
        currentPage++;
      }
    } catch (error) {
      console.error('Error generating report:', error);
    }

    rows.sort((a, b) => new Date(b.uploadDate).getTime() - new Date(a.uploadDate).getTime());
    this.totalPdfs = rows.length;
    this.totalSizeReadable = this.formatBytes(this.totalSizeBytes);
    this.reportData$.next(rows);
    this.loading$.next(false);
  }

  exportCsv() {
    const rows = this.reportData$.getValue();
    if (!rows.length) return;

    const headers = ['Upload Date', 'File Name', 'File Number', 'PDF File Name', 'File Size'];
    const csvLines = [headers.join(',')];
    
    rows.forEach(item => {
      item.pdfs.forEach((pdf, index) => {
        if (index === 0) {
          csvLines.push(`"${item.uploadDate}","${item.fileName}","${item.fileNumber}","${pdf.pdfName}","${pdf.sizeReadable}"`);
        } else {
          csvLines.push(`"","","","${pdf.pdfName}","${pdf.sizeReadable}"`);
        }
      });
    });
    
    csvLines.push(`\nTotal PDFs: ${this.totalPdfs},Total Size: ${this.totalSizeReadable}`);
    const csvContent = csvLines.join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `pdf_upload_report_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  async exportPdf() {
    const rows = this.reportData$.getValue();
    if (!rows.length) return;
    
    this.isExportingPdf = true;

    // Wait a tick for Angular to update the UI (disable button, show spinner)
    setTimeout(async () => {
      try {
        // @ts-ignore
        const jsPDFModule: any = await import('jspdf');
        const jsPDF = jsPDFModule.default ? jsPDFModule.default : (jsPDFModule.jsPDF || jsPDFModule);
        
        // @ts-ignore
        const autoTableModule: any = await import('jspdf-autotable');
        const autoTable = autoTableModule.default ? autoTableModule.default : autoTableModule;

        const doc = new jsPDF('p', 'pt', 'a4');

        // Title
        doc.setFontSize(18);
        doc.setTextColor(68, 68, 68);
        doc.text('PDF Uploads Report', 40, 40);

        // Metadata
        doc.setFontSize(10);
        doc.setTextColor(102, 102, 102);
        doc.text(`Generated on: ${new Date().toLocaleString()}`, 40, 60);
        doc.text(`Total PDFs Uploaded: ${this.totalPdfs}`, 40, 75);
        doc.text(`Total Storage Used: ${this.totalSizeReadable}`, 40, 90);

        const tableData: any[] = [];
        
        rows.forEach(item => {
          item.pdfs.forEach((pdf, index) => {
            if (index === 0) {
              tableData.push([
                { content: new Date(item.uploadDate).toLocaleString(), rowSpan: item.pdfs.length, styles: { valign: 'middle' } },
                { content: item.fileName, rowSpan: item.pdfs.length, styles: { valign: 'middle' } },
                { content: item.fileNumber, rowSpan: item.pdfs.length, styles: { valign: 'middle' } },
                pdf.pdfName,
                pdf.sizeReadable
              ]);
            } else {
              tableData.push([
                pdf.pdfName,
                pdf.sizeReadable
              ]);
            }
          });
        });

        autoTable(doc, {
          startY: 110,
          head: [['Upload Date', 'File Name', 'File Number', 'PDF File Name', 'File Size']],
          body: tableData,
          theme: 'grid',
          headStyles: { fillColor: [248, 249, 250], textColor: [33, 37, 41], lineColor: [222, 226, 230], lineWidth: 1 },
          bodyStyles: { lineColor: [222, 226, 230], lineWidth: 1 },
          styles: { fontSize: 9, cellPadding: 5 }
        });

        doc.save(`pdf_upload_report_${new Date().toISOString().split('T')[0]}.pdf`);
      } catch (e) {
        console.error('Failed to load jspdf or jspdf-autotable', e);
        alert('Error generating PDF');
      } finally {
        this.isExportingPdf = false;
      }
    }, 50);
  }
}
