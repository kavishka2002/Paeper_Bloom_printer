import {create} from 'zustand';

type WorkspaceValues={
 view:string;
 ticketArtwork:string;
 photoStudio:boolean;
 photoDraft:string[];
 lightenPhotoDraft:boolean;
 search:string;
 attachment:string;
 scannerAttachment:string;
 pdfPrintAttachment:string;
 pdfBatchDraft:string[];
 autoPdfPrint:boolean;
 job:string;
 customer:string;
 orderScope:'all'|'open';
};

export const useWorkspace=create<WorkspaceValues&{set:(values:Partial<WorkspaceValues>)=>void}>(set=>({
 view:'Dashboard',ticketArtwork:'',photoStudio:false,photoDraft:[],lightenPhotoDraft:false,search:'',
 attachment:'',scannerAttachment:'',
 pdfPrintAttachment:'',pdfBatchDraft:[],autoPdfPrint:localStorage.getItem('autoPdfPrint')!=='off',
 job:'',customer:'',orderScope:'all',set
}));
